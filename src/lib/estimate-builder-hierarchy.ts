/**
 * Estimate builder hierarchy rows. Writes areas, systems, zones, shells,
 * muscles, and flow links. Hour edits go to line_items on this estimate.
 */
import {
  BuilderRuleError,
  coerceQty,
  connectItems,
  emptyBuilderStructure,
  itemLabel,
  padSlots,
  parseLoadType,
  placePoint,
} from "./estimate-builder-core.ts";
import { centCost, planDeepCopy, type CopyBoard, type CopyLine } from "./estimate-builder-copy.ts";
import { clampToContents, contentMinimum, EMPTY_FRAME } from "./estimate-builder-layout.ts";
import type { FrameKind } from "./estimate-builder-pin.ts";
import { sectionNameKey } from "./estimate-sections-core.ts";
import {
  assertEstimateLocalWrite,
  brokenLinkIds,
  cleanShellAttributes,
  cleanShellType,
  flowLinksAfterDrag,
  FRAME_HEAD,
  FRAME_PAD,
  laborTypeLabel,
  localLaborColumn,
  layoutBoardFrames,
  packShellTiles,
  parseComplementPct,
  planLoadedHierarchy,
  planSectionOrder,
  prepareShellCopy,
  shellForEstimateLine,
  type HierarchyItem,
  type MuscleEntry,
  type ShellWorkingLine,
} from "./estimate-builder-shell.ts";
import { emptyLineHours, type LineHours } from "./catalog-line-hours.ts";
import { roundHours } from "./line-hours-core.ts";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

const RECEIVE = ["receives_from_1", "receives_from_2", "receives_from_3", "receives_from_4", "receives_from_5"] as const;
const SEND = ["sends_to_1", "sends_to_2", "sends_to_3", "sends_to_4", "sends_to_5"] as const;

type Structure = ReturnType<typeof emptyBuilderStructure>;

async function frameSizeColumns(q: Query): Promise<string> {
  const rows = await q<{ n: number }>(
    `select count(*)::int as n from information_schema.columns
      where table_schema = 'public' and table_name = 'estimate_builder_areas' and column_name = 'width'`,
  );
  return Number(rows[0]?.n) > 0 ? "width, height" : "null::float8 as width, null::float8 as height";
}

function frameSize(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export async function loadBuilderHierarchy(q: Query, userId: string, projectId: number): Promise<Structure> {
  const size = await frameSizeColumns(q);
  const areas = await q<{ id: number; name: string; pos_x: number; pos_y: number; sort_order: number; width: number | null; height: number | null }>(
    `select id, name, pos_x, pos_y, sort_order, ${size}
       from estimate_builder_areas
      where user_id = $1 and project_id = $2
      order by sort_order, id`,
    [userId, projectId],
  );
  const systems = await q<{ id: number; area_id: number; name: string; pos_x: number; pos_y: number; sort_order: number; width: number | null; height: number | null }>(
    `select id, area_id, name, pos_x, pos_y, sort_order, ${size}
       from estimate_builder_systems
      where user_id = $1 and project_id = $2
      order by sort_order, id`,
    [userId, projectId],
  );
  const zones = await q<{ id: number; system_id: number; name: string; pos_x: number; pos_y: number; sort_order: number; width: number | null; height: number | null }>(
    `select id, system_id, name, pos_x, pos_y, sort_order, ${size}
       from estimate_builder_zones
      where user_id = $1 and project_id = $2
      order by sort_order, id`,
    [userId, projectId],
  );
  const shells = await q<{
    id: number;
    zone_id: number;
    section_id: number | null;
    name: string;
    shell_type: string;
    pos_x: number;
    pos_y: number;
    sort_order: number;
  }>(
    `select id, zone_id, section_id, name, shell_type, pos_x, pos_y, sort_order
       from estimate_builder_shells
      where user_id = $1 and project_id = $2
      order by sort_order, id`,
    [userId, projectId],
  );
  const shellIds = shells.map((row) => Number(row.id));
  const attrs = shellIds.length
    ? await q<{ shell_id: number; attr_key: string; attr_value: string }>(
        `select shell_id, attr_key, attr_value
           from estimate_builder_shell_attrs
          where shell_id = any($1::int[])
          order by shell_id, slot`,
        [shellIds],
      )
    : [];
  const muscles = await q<{ id: number; shell_id: number; labor_key: string; label: string; pos_x: number; pos_y: number }>(
    `select id, shell_id, labor_key, label, pos_x, pos_y
       from estimate_builder_muscles
      where user_id = $1 and project_id = $2
      order by shell_id, id`,
    [userId, projectId],
  );
  const muscleIds = muscles.map((row) => Number(row.id));
  const entries = muscleIds.length
    ? await q<{ id: number; muscle_id: number; item_id: number | null; source: string; hours: number; qty: number; label: string }>(
        `select id, muscle_id, item_id, source, hours, qty, label
           from estimate_builder_muscle_entries
          where muscle_id = any($1::int[])
          order by muscle_id, id`,
        [muscleIds],
      )
    : [];
  const flow = await q<{
    id: number;
    kind: string;
    from_shell_id: number | null;
    to_shell_id: number | null;
    from_system_id: number | null;
    to_system_id: number | null;
  }>(
    `select id, kind, from_shell_id, to_shell_id, from_system_id, to_system_id
       from estimate_builder_flow_links
      where user_id = $1 and project_id = $2
      order by id`,
    [userId, projectId],
  );
  const muscleLinks = await q<{ id: number; from_muscle_id: number; to_muscle_id: number; complement_pct: number }>(
    `select id, from_muscle_id, to_muscle_id, complement_pct
       from estimate_builder_muscle_links
      where user_id = $1 and project_id = $2
      order by id`,
    [userId, projectId],
  );
  const attrsOf = new Map<number, { key: string; value: string }[]>();
  for (const row of attrs) {
    const list = attrsOf.get(Number(row.shell_id)) ?? [];
    list.push({ key: row.attr_key ?? "", value: row.attr_value ?? "" });
    attrsOf.set(Number(row.shell_id), list);
  }
  const entriesOf = new Map<number, Structure["muscles"][number]["entries"]>();
  for (const row of entries) {
    if (row.item_id == null) continue;
    const list = entriesOf.get(Number(row.muscle_id)) ?? [];
    list.push({
      id: Number(row.id),
      itemId: Number(row.item_id),
      source: row.source === "standalone" ? "standalone" : "bucket",
      hours: Number(row.hours) || 0,
      qty: Number(row.qty) || 1,
      label: row.label ?? "",
    });
    entriesOf.set(Number(row.muscle_id), list);
  }
  return {
    areas: areas.map((row) => ({
      id: Number(row.id),
      name: row.name ?? "",
      x: Number(row.pos_x) || 0,
      y: Number(row.pos_y) || 0,
      sortOrder: Number(row.sort_order) || 0,
      width: frameSize(row.width),
      height: frameSize(row.height),
    })),
    systems: systems.map((row) => ({
      id: Number(row.id),
      areaId: Number(row.area_id),
      name: row.name ?? "",
      x: Number(row.pos_x) || 0,
      y: Number(row.pos_y) || 0,
      sortOrder: Number(row.sort_order) || 0,
      width: frameSize(row.width),
      height: frameSize(row.height),
    })),
    zones: zones.map((row) => ({
      id: Number(row.id),
      systemId: Number(row.system_id),
      name: row.name ?? "",
      x: Number(row.pos_x) || 0,
      y: Number(row.pos_y) || 0,
      sortOrder: Number(row.sort_order) || 0,
      width: frameSize(row.width),
      height: frameSize(row.height),
    })),
    shells: shells.map((row) => ({
      id: Number(row.id),
      zoneId: Number(row.zone_id),
      sectionId: row.section_id == null ? null : Number(row.section_id),
      name: row.name ?? "",
      shellType: row.shell_type || "conveyor",
      x: Number(row.pos_x) || 0,
      y: Number(row.pos_y) || 0,
      sortOrder: Number(row.sort_order) || 0,
      attributes: attrsOf.get(Number(row.id)) ?? [],
    })),
    muscles: muscles.map((row) => ({
      id: Number(row.id),
      shellId: Number(row.shell_id),
      laborKey: row.labor_key ?? "",
      label: row.label ?? "",
      x: Number(row.pos_x) || 0,
      y: Number(row.pos_y) || 0,
      entries: entriesOf.get(Number(row.id)) ?? [],
    })),
    flowLinks: flow.flatMap((row) => {
      const fromId = row.kind === "system" ? row.from_system_id : row.from_shell_id;
      const toId = row.kind === "system" ? row.to_system_id : row.to_shell_id;
      if (fromId == null || toId == null) return [];
      return [{ id: Number(row.id), kind: row.kind === "system" ? "system" as const : "shell" as const, fromId: Number(fromId), toId: Number(toId) }];
    }),
    muscleLinks: muscleLinks.map((row) => ({
      id: Number(row.id),
      fromId: Number(row.from_muscle_id),
      toId: Number(row.to_muscle_id),
      complementPct: Number(row.complement_pct) || 0,
    })),
  };
}

type LoadedRow = {
  id: number;
  section_name: string;
  part_number: string;
  description: string;
  unit: string;
  unit_cost: number;
  qty: number;
  load_amps: number;
  load_type: string;
  power_zone: string;
  sort_order: number;
  price_list: string | null;
  eng_hours: number;
  eng_ot_hours: number;
  shop_hours: number;
  su_db_hours: number;
  su_db_ot_hours: number;
  sb_hours: number;
  sb_ot_hours: number;
  shop_wire_hours: number;
  part_section: string;
  part_type: string;
  shell_id: number | null;
  estimate_section_id: number | null;
  line_id: number | null;
};

export async function installLoadedHierarchy(
  q: Query,
  input: { userId: string; catalogUserId: string; projectId: number },
): Promise<void> {
  const existing = await q<{ id: number }>(
    `select id from estimate_builder_shells where user_id = $1 and project_id = $2 limit 1`,
    [input.userId, input.projectId],
  );
  if (existing[0]) {
    await reseatLoadedShells(q, input);
    return;
  }
  const sections = await q<{ id: number; name: string; sort_order: number }>(
    `select id, name, sort_order from estimate_sections where project_id = $1 order by sort_order, id`,
    [input.projectId],
  );
  const rows = await loadHierarchyItems(q, input.userId, input.projectId);
  if (!sections.length && !rows.length) return;
  const laborNames = await loadLaborNames(q);
  const plan = planLoadedHierarchy({
    sections: sections.map((row) => ({ id: Number(row.id), name: row.name ?? "", sortOrder: Number(row.sort_order) || 0 })),
    items: rows.map(toHierarchyItem),
    laborNames,
  });
  const area = await insertReturning(q,
    `insert into estimate_builder_areas (user_id, project_id, name, pos_x, pos_y, sort_order)
     values ($1, $2, $3, $4, $5, 0) returning id`,
    [input.userId, input.projectId, plan.area.name, plan.area.x, plan.area.y],
  );
  const system = await insertReturning(q,
    `insert into estimate_builder_systems (user_id, project_id, area_id, name, pos_x, pos_y, sort_order)
     values ($1, $2, $3, $4, $5, $6, 0) returning id`,
    [input.userId, input.projectId, area, plan.system.name, plan.system.x, plan.system.y],
  );
  const zoneIds = new Map<string, number>();
  for (let index = 0; index < plan.zones.length; index += 1) {
    const zone = plan.zones[index]!;
    const id = await insertReturning(q,
      `insert into estimate_builder_zones (user_id, project_id, system_id, name, pos_x, pos_y, sort_order)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [input.userId, input.projectId, system, zone.name, zone.x, zone.y, index],
    );
    zoneIds.set(zone.key, id);
  }
  const shellIds = new Map<string, number>();
  for (const shell of plan.shells) {
    const zoneId = zoneIds.get(shell.zoneKey);
    if (!zoneId) continue;
    const id = await insertReturning(q,
      `insert into estimate_builder_shells (
         user_id, project_id, zone_id, section_id, name, shell_type, pos_x, pos_y, sort_order
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [input.userId, input.projectId, zoneId, shell.sectionId, shell.name, shell.shellType, shell.x, shell.y, shell.sortOrder],
    );
    shellIds.set(shell.key, id);
  }
  for (const item of plan.items) {
    const shellId = shellIds.get(item.shellKey);
    if (!shellId) continue;
    const shellName = plan.shells.find((shell) => shell.key === item.shellKey)?.name ?? "";
    await q(
      `update estimate_builder_items
          set pos_x = $1, pos_y = $2, shell_id = $3, belongs_to = $4, updated_at = now()
        where id = $5 and user_id = $6 and project_id = $7`,
      [item.x, item.y, shellId, shellName, item.id, input.userId, input.projectId],
    );
  }
  for (const muscle of plan.muscles) {
    const shellId = shellIds.get(muscle.shellKey);
    if (!shellId) continue;
    await insertMuscle(q, input, shellId, muscle.laborKey, muscle.label, muscle.x, muscle.y, muscle.entries);
  }
  await writeChains(q, input.userId, input.projectId, plan.chains);
  for (const link of plan.flow) {
    const fromId = shellIds.get(link.fromKey);
    const toId = shellIds.get(link.toKey);
    if (!fromId || !toId) continue;
    await insertFlow(q, input, "shell", fromId, toId);
  }
}

export async function applyShellSectionOrder(q: Query, userId: string, projectId: number): Promise<void> {
  const sections = await q<{ id: number; sort_order: number }>(
    `select id, sort_order from estimate_sections where project_id = $1 order by sort_order, id`,
    [projectId],
  );
  const shells = await q<{ id: number; section_id: number | null; sort_order: number }>(
    `select id, section_id, sort_order from estimate_builder_shells where user_id = $1 and project_id = $2`,
    [userId, projectId],
  );
  const links = await q<{ from_shell_id: number; to_shell_id: number }>(
    `select from_shell_id, to_shell_id
       from estimate_builder_flow_links
      where user_id = $1 and project_id = $2 and kind = 'shell'`,
    [userId, projectId],
  );
  const sectionSort = new Map(sections.map((row) => [Number(row.id), Number(row.sort_order) || 0]));
  const plan = planSectionOrder({
    sections: sections.map((row) => ({ id: Number(row.id), sortOrder: Number(row.sort_order) || 0 })),
    shells: shells
      .filter((row) => row.section_id != null)
      .map((row) => ({
        id: Number(row.id),
        sectionId: Number(row.section_id),
        sortOrder: sectionSort.get(Number(row.section_id)) ?? (Number(row.sort_order) || 0),
      })),
    links: links.map((row) => ({ fromId: Number(row.from_shell_id), toId: Number(row.to_shell_id) })),
  });
  if (!plan.ok) throw new BuilderRuleError(plan.error);
  for (const update of plan.updates) {
    await q(
      `update estimate_sections set sort_order = $1 where id = $2 and project_id = $3 and sort_order is distinct from $1`,
      [update.sortOrder, update.id, projectId],
    );
    await q(
      `update estimate_builder_shells
          set sort_order = $1, updated_at = now()
        where section_id = $2 and user_id = $3 and project_id = $4 and sort_order is distinct from $1`,
      [update.sortOrder, update.id, userId, projectId],
    );
  }
}

type StillRef = { kind: "area" | "system" | "zone" | "shell"; id: number };

function stillIds(still: readonly StillRef[], kind: StillRef["kind"]): Set<number> {
  const ids = new Set<number>();
  for (const row of still) if (row.kind === kind && Number.isInteger(row.id) && row.id > 0) ids.add(row.id);
  return ids;
}

export async function moveBuilderFrame(
  q: Query,
  input: {
    userId: string;
    projectId: number;
    kind: "area" | "system" | "zone" | "shell";
    id: number;
    x: unknown;
    y: unknown;
    still?: readonly StillRef[];
    parentId?: number | null;
  },
): Promise<string> {
  const point = placePoint(input.x, input.y);
  const still = input.still ?? [];
  if (input.parentId != null && input.parentId > 0) await reparentFrame(q, input);
  if (input.kind === "shell") return moveShell(q, input.userId, input.projectId, input.id, point, still);
  if (input.kind === "zone") return moveZone(q, input.userId, input.projectId, input.id, point, still);
  if (input.kind === "area") return moveArea(q, input.userId, input.projectId, input.id, point, still);
  return moveSystem(q, input.userId, input.projectId, input.id, point, still);
}

async function moveShell(
  q: Query,
  userId: string,
  projectId: number,
  id: number,
  point: { x: number; y: number },
  still: readonly StillRef[],
): Promise<string> {
  const loaded = await loadShellPackRows(q, userId, projectId);
  const current = loaded.shells.find((row) => row.id === id);
  if (!current) throw new BuilderRuleError("That shell is not on this estimate.");
  const packed = packShellTiles({
    zones: loaded.zones,
    shells: loaded.shells,
    links: loaded.links.map((link) => ({ fromId: Number(link.fromId), toId: Number(link.toId) })),
  });
  const from = packed.get(id) ?? { x: current.x, y: current.y };
  const decision = flowLinksAfterDrag({
    kind: "shell",
    id: String(id),
    parentId: String(current.zoneId),
    from,
    to: point,
    peers: loaded.shells.map((row) => {
      const at = packed.get(row.id) ?? { x: row.x, y: row.y };
      return { id: String(row.id), parentId: String(row.zoneId), x: at.x, y: at.y };
    }),
    links: loaded.links,
  });
  await applyFlowDecision(q, { userId, projectId, kind: "shell", decision });
  const after = await loadShellPackRows(q, userId, projectId);
  const nextPacked = packShellTiles({
    zones: after.zones,
    shells: after.shells,
    links: after.links.map((link) => ({ fromId: Number(link.fromId), toId: Number(link.toId) })),
  });
  const heldShells = stillIds(still, "shell");
  for (const shell of after.shells) {
    if (heldShells.has(shell.id)) continue;
    const at = nextPacked.get(shell.id);
    if (!at) continue;
    const stored = placePoint(at.x, at.y);
    const dx = stored.x - shell.x;
    const dy = stored.y - shell.y;
    if (dx === 0 && dy === 0) continue;
    const sql = `update estimate_builder_shells set pos_x = $1, pos_y = $2, updated_at = now()
      where id = $3 and user_id = $4 and project_id = $5`;
    assertEstimateLocalWrite(sql);
    await q(sql, [stored.x, stored.y, shell.id, userId, projectId]);
    await shiftShellContents(q, userId, projectId, [shell.id], dx, dy);
  }
  return decision.hint;
}

type ShellPackRow = { id: number; zoneId: number; sortOrder: number; x: number; y: number };

async function loadShellPackRows(
  q: Query,
  userId: string,
  projectId: number,
): Promise<{ shells: ShellPackRow[]; zones: { id: number; x: number; y: number }[]; links: { id: string; fromId: string; toId: string }[] }> {
  const shells = await q<{ id: number; zone_id: number; sort_order: number; pos_x: number; pos_y: number }>(
    `select id, zone_id, sort_order, pos_x, pos_y from estimate_builder_shells where user_id = $1 and project_id = $2`,
    [userId, projectId],
  );
  const zones = await q<{ id: number; pos_x: number; pos_y: number }>(
    `select id, pos_x, pos_y from estimate_builder_zones where user_id = $1 and project_id = $2`,
    [userId, projectId],
  );
  const links = await q<{ id: number; from_shell_id: number; to_shell_id: number }>(
    `select id, from_shell_id, to_shell_id from estimate_builder_flow_links
      where user_id = $1 and project_id = $2 and kind = 'shell'`,
    [userId, projectId],
  );
  return {
    shells: shells.map((row) => ({
      id: Number(row.id),
      zoneId: Number(row.zone_id),
      sortOrder: Number(row.sort_order) || 0,
      x: Number(row.pos_x) || 0,
      y: Number(row.pos_y) || 0,
    })),
    zones: zones.map((row) => ({ id: Number(row.id), x: Number(row.pos_x) || 0, y: Number(row.pos_y) || 0 })),
    links: links.map((row) => ({
      id: String(row.id),
      fromId: String(row.from_shell_id),
      toId: String(row.to_shell_id),
    })),
  };
}

function assertShellCopySql(sql: string): void {
  assertEstimateLocalWrite(sql);
  if (/\bline_items\b|\bestimate_sections\b|\bparts\b/i.test(sql)) {
    throw new BuilderRuleError("Shell edits stay on the Builder working copy.");
  }
}

/** Writes one shell's parts and labor onto the Builder tables. Estimate lines stay as they are. */
export async function saveShellWorkingCopy(
  q: Query,
  input: { userId: string; projectId: number; shellId: number; lines: readonly ShellWorkingLine[] },
): Promise<void> {
  const prepared = prepareShellCopy(input.lines);
  if (!prepared.ok) throw new BuilderRuleError(prepared.error);
  const shellRows = await q<{ id: number; name: string }>(
    `select id, name from estimate_builder_shells where id = $1 and user_id = $2 and project_id = $3`,
    [input.shellId, input.userId, input.projectId],
  );
  const shell = shellRows[0];
  if (!shell) throw new BuilderRuleError("That shell is not on this estimate.");
  const shellName = String(shell.name ?? "").trim().slice(0, 80) || "Section";
  const existing = await q<{ id: number }>(
    `select id from estimate_builder_items where shell_id = $1 and user_id = $2 and project_id = $3`,
    [input.shellId, input.userId, input.projectId],
  );
  const existingIds = new Set(existing.map((row) => Number(row.id)));
  const kept = new Map<number, number>();
  for (const line of prepared.lines) {
    const qty = line.kind === "labor" ? line.labor[0]?.hours ?? line.qty : line.qty;
    if (line.itemId != null) {
      if (!existingIds.has(line.itemId)) throw new BuilderRuleError("That line is not in this shell.");
      const sql = `update estimate_builder_items
          set name = $1, part_number = $2, qty = $3, unit = $4, unit_cost = $5, updated_at = now()
        where id = $6 and shell_id = $7 and user_id = $8 and project_id = $9
        returning id`;
      assertShellCopySql(sql);
      const rows = await q<{ id: number }>(sql, [
        line.description,
        line.partNumber,
        qty,
        line.unit,
        line.unitCost,
        line.itemId,
        input.shellId,
        input.userId,
        input.projectId,
      ]);
      if (!rows[0]) throw new BuilderRuleError("That line is not in this shell.");
      kept.set(line.itemId, line.itemId);
      continue;
    }
    const sql = `insert into estimate_builder_items (
        user_id, project_id, shell_id, source_kind, part_number, name, unit, unit_cost, qty, belongs_to, pos_x, pos_y
      ) values ($1, $2, $3, 'part', $4, $5, $6, $7, $8, $9, 0, 0)
      returning id`;
    assertShellCopySql(sql);
    const id = await insertReturning(q, sql, [
      input.userId,
      input.projectId,
      input.shellId,
      line.partNumber,
      line.description,
      line.unit,
      line.unitCost,
      qty,
      shellName,
    ]);
    kept.set(id, id);
    line.itemId = id;
  }
  const remove = [...existingIds].filter((itemId) => !kept.has(itemId));
  if (remove.length) {
    const sql = `delete from estimate_builder_items
      where user_id = $1 and project_id = $2 and shell_id = $3 and id = any($4::int[])`;
    assertShellCopySql(sql);
    await q(sql, [input.userId, input.projectId, input.shellId, remove]);
  }
  await syncShellLabor(q, input.userId, input.projectId, input.shellId, prepared.lines);
}

async function syncShellLabor(
  q: Query,
  userId: string,
  projectId: number,
  shellId: number,
  lines: readonly ShellWorkingLine[],
): Promise<void> {
  const wanted = new Map<string, { label: string; entries: { itemId: number; source: "bucket" | "standalone"; hours: number; qty: number; label: string }[] }>();
  for (const line of lines) {
    if (line.itemId == null) continue;
    for (const entry of line.labor) {
      let group = wanted.get(entry.laborKey);
      if (!group) {
        group = { label: laborTypeLabel(entry.laborKey), entries: [] };
        wanted.set(entry.laborKey, group);
      }
      group.entries.push({
        itemId: line.itemId,
        source: entry.source,
        hours: entry.hours,
        qty: entry.source === "standalone" ? entry.hours : line.qty,
        label: (line.partNumber || line.description || entry.label).slice(0, 80),
      });
    }
  }
  const muscles = await q<{ id: number; labor_key: string }>(
    `select id, labor_key from estimate_builder_muscles where shell_id = $1 and user_id = $2 and project_id = $3`,
    [shellId, userId, projectId],
  );
  const byKey = new Map(muscles.map((row) => [row.labor_key, Number(row.id)]));
  for (const [key, group] of wanted) {
    let muscleId = byKey.get(key);
    if (!muscleId) {
      const sql = `insert into estimate_builder_muscles (user_id, project_id, shell_id, labor_key, label, pos_x, pos_y)
        values ($1, $2, $3, $4, $5, 0, 0) returning id`;
      assertShellCopySql(sql);
      muscleId = await insertReturning(q, sql, [userId, projectId, shellId, key, group.label]);
      byKey.set(key, muscleId);
    } else {
      const sql = `update estimate_builder_muscles set label = $1, updated_at = now()
        where id = $2 and user_id = $3 and project_id = $4 and shell_id = $5`;
      assertShellCopySql(sql);
      await q(sql, [group.label, muscleId, userId, projectId, shellId]);
    }
    const stored = await q<{ id: number; item_id: number }>(
      `select id, item_id from estimate_builder_muscle_entries where muscle_id = $1`,
      [muscleId],
    );
    const entryByItem = new Map(stored.map((row) => [Number(row.item_id), Number(row.id)]));
    const keepItems: number[] = [];
    for (const entry of group.entries) {
      keepItems.push(entry.itemId);
      const entryId = entryByItem.get(entry.itemId);
      if (entryId) {
        const sql = `update estimate_builder_muscle_entries
            set hours = $1, qty = $2, label = $3, source = $4
          where id = $5 and muscle_id = $6`;
        assertShellCopySql(sql);
        await q(sql, [entry.hours, entry.qty, entry.label, entry.source, entryId, muscleId]);
      } else {
        const sql = `insert into estimate_builder_muscle_entries (muscle_id, item_id, source, hours, qty, label)
          values ($1, $2, $3, $4, $5, $6)`;
        assertShellCopySql(sql);
        await q(sql, [muscleId, entry.itemId, entry.source, entry.hours, entry.qty, entry.label]);
      }
    }
    const drop = stored.map((row) => Number(row.item_id)).filter((itemId) => !keepItems.includes(itemId));
    if (drop.length) {
      const sql = `delete from estimate_builder_muscle_entries where muscle_id = $1 and item_id = any($2::int[])`;
      assertShellCopySql(sql);
      await q(sql, [muscleId, drop]);
    }
  }
  const stale = muscles.filter((row) => !wanted.has(row.labor_key)).map((row) => Number(row.id));
  if (stale.length) {
    const sql = `delete from estimate_builder_muscles
      where user_id = $1 and project_id = $2 and shell_id = $3 and id = any($4::int[])`;
    assertShellCopySql(sql);
    await q(sql, [userId, projectId, shellId, stale]);
  }
}

async function moveSystem(
  q: Query,
  userId: string,
  projectId: number,
  id: number,
  point: { x: number; y: number },
  still: readonly StillRef[],
): Promise<string> {
  const rows = await q<{ pos_x: number; pos_y: number; area_id: number }>(
    `select pos_x, pos_y, area_id from estimate_builder_systems where id = $1 and user_id = $2 and project_id = $3`,
    [id, userId, projectId],
  );
  const current = rows[0];
  if (!current) throw new BuilderRuleError("That system is not on this estimate.");
  const from = { x: Number(current.pos_x) || 0, y: Number(current.pos_y) || 0 };
  const dx = point.x - from.x;
  const dy = point.y - from.y;
  await q(
    `update estimate_builder_systems set pos_x = $1, pos_y = $2, updated_at = now() where id = $3 and user_id = $4 and project_id = $5`,
    [point.x, point.y, id, userId, projectId],
  );
  const heldZones = stillIds(still, "zone");
  if (heldZones.size === 0) {
    await q(
      `update estimate_builder_zones set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
      where system_id = $3 and user_id = $4 and project_id = $5`,
      [dx, dy, id, userId, projectId],
    );
  } else {
    await q(
      `update estimate_builder_zones set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
      where system_id = $3 and user_id = $4 and project_id = $5 and id <> all($6::int[])`,
      [dx, dy, id, userId, projectId, [...heldZones]],
    );
  }
  const shells = await q<{ id: number; zone_id: number; pos_x: number; pos_y: number }>(
    `select s.id, s.zone_id, s.pos_x, s.pos_y
       from estimate_builder_shells s
       join estimate_builder_zones z on z.id = s.zone_id
      where z.system_id = $1 and s.user_id = $2 and s.project_id = $3`,
    [id, userId, projectId],
  );
  const heldShells = stillIds(still, "shell");
  const shellIds = shells
    .filter((row) => !heldZones.has(Number(row.zone_id)) && !heldShells.has(Number(row.id)))
    .map((row) => Number(row.id));
  if (shellIds.length) {
    await q(
      `update estimate_builder_shells set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
        where id = any($3::int[]) and user_id = $4 and project_id = $5`,
      [dx, dy, shellIds, userId, projectId],
    );
    await shiftShellContents(q, userId, projectId, shellIds, dx, dy);
  }
  const systems = await q<{ id: number; area_id: number; pos_x: number; pos_y: number }>(
    `select id, area_id, pos_x, pos_y from estimate_builder_systems where user_id = $1 and project_id = $2`,
    [userId, projectId],
  );
  const systemLinks = await q<{ id: number; from_system_id: number; to_system_id: number }>(
    `select id, from_system_id, to_system_id from estimate_builder_flow_links
      where user_id = $1 and project_id = $2 and kind = 'system'`,
    [userId, projectId],
  );
  const decision = flowLinksAfterDrag({
    kind: "system",
    id: String(id),
    parentId: String(current.area_id),
    from,
    to: point,
    peers: systems.map((row) => ({
      id: String(row.id),
      parentId: String(row.area_id),
      x: Number(row.id) === id ? point.x : Number(row.pos_x) || 0,
      y: Number(row.id) === id ? point.y : Number(row.pos_y) || 0,
    })),
    links: systemLinks.map((row) => ({ id: String(row.id), fromId: String(row.from_system_id), toId: String(row.to_system_id) })),
  });
  await applyFlowDecision(q, { userId, projectId, kind: "system", decision });
  const allShells = await q<{ id: number; pos_x: number; pos_y: number }>(
    `select id, pos_x, pos_y from estimate_builder_shells where user_id = $1 and project_id = $2`,
    [userId, projectId],
  );
  const moved = new Set(shellIds);
  const start = new Map<string, { x: number; y: number }>();
  const next = new Map<string, { x: number; y: number }>();
  for (const shell of allShells) {
    const x = Number(shell.pos_x) || 0;
    const y = Number(shell.pos_y) || 0;
    next.set(String(shell.id), { x, y });
    start.set(String(shell.id), moved.has(Number(shell.id)) ? { x: x - dx, y: y - dy } : { x, y });
  }
  const shellLinks = await q<{ id: number; from_shell_id: number; to_shell_id: number }>(
    `select id, from_shell_id, to_shell_id from estimate_builder_flow_links
      where user_id = $1 and project_id = $2 and kind = 'shell'`,
    [userId, projectId],
  );
  const broken = brokenLinkIds(
    shellLinks.map((row) => ({ id: String(row.id), fromId: String(row.from_shell_id), toId: String(row.to_shell_id) })),
    start,
    next,
  );
  if (broken.length) {
    await q(
      `delete from estimate_builder_flow_links where user_id = $1 and project_id = $2 and id = any($3::int[])`,
      [userId, projectId, broken.map(Number)],
    );
  }
  return decision.hint;
}

async function moveZone(
  q: Query,
  userId: string,
  projectId: number,
  id: number,
  point: { x: number; y: number },
  still: readonly StillRef[],
): Promise<string> {
  const rows = await q<{ pos_x: number; pos_y: number }>(
    `select pos_x, pos_y from estimate_builder_zones where id = $1 and user_id = $2 and project_id = $3`,
    [id, userId, projectId],
  );
  const current = rows[0];
  if (!current) throw new BuilderRuleError("That zone is not on this estimate.");
  const from = { x: Number(current.pos_x) || 0, y: Number(current.pos_y) || 0 };
  const dx = point.x - from.x;
  const dy = point.y - from.y;
  await q(
    `update estimate_builder_zones set pos_x = $1, pos_y = $2, updated_at = now() where id = $3 and user_id = $4 and project_id = $5`,
    [point.x, point.y, id, userId, projectId],
  );
  if (dx === 0 && dy === 0) return "";
  const held = stillIds(still, "shell");
  const shells = await q<{ id: number }>(
    `select id from estimate_builder_shells where zone_id = $1 and user_id = $2 and project_id = $3`,
    [id, userId, projectId],
  );
  const shellIds = shells.map((row) => Number(row.id)).filter((shellId) => !held.has(shellId));
  if (!shellIds.length) return "";
  await q(
    `update estimate_builder_shells set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
      where id = any($3::int[]) and user_id = $4 and project_id = $5`,
    [dx, dy, shellIds, userId, projectId],
  );
  await shiftShellContents(q, userId, projectId, shellIds, dx, dy);
  return "";
}

async function moveArea(
  q: Query,
  userId: string,
  projectId: number,
  id: number,
  point: { x: number; y: number },
  still: readonly StillRef[],
): Promise<string> {
  const rows = await q<{ pos_x: number; pos_y: number }>(
    `select pos_x, pos_y from estimate_builder_areas where id = $1 and user_id = $2 and project_id = $3`,
    [id, userId, projectId],
  );
  const current = rows[0];
  if (!current) throw new BuilderRuleError("That area is not on this estimate.");
  const from = { x: Number(current.pos_x) || 0, y: Number(current.pos_y) || 0 };
  const dx = point.x - from.x;
  const dy = point.y - from.y;
  await q(
    `update estimate_builder_areas set pos_x = $1, pos_y = $2, updated_at = now() where id = $3 and user_id = $4 and project_id = $5`,
    [point.x, point.y, id, userId, projectId],
  );
  if (dx === 0 && dy === 0) return "";
  const heldSystems = stillIds(still, "system");
  const heldZones = stillIds(still, "zone");
  const heldShells = stillIds(still, "shell");
  const systems = await q<{ id: number }>(
    `select id from estimate_builder_systems where area_id = $1 and user_id = $2 and project_id = $3`,
    [id, userId, projectId],
  );
  const systemIds = systems.map((row) => Number(row.id)).filter((systemId) => !heldSystems.has(systemId));
  if (systemIds.length) {
    await q(
      `update estimate_builder_systems set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
        where id = any($3::int[]) and user_id = $4 and project_id = $5`,
      [dx, dy, systemIds, userId, projectId],
    );
  }
  const zones = systemIds.length
    ? await q<{ id: number }>(
        `select id from estimate_builder_zones where system_id = any($1::int[]) and user_id = $2 and project_id = $3`,
        [systemIds, userId, projectId],
      )
    : [];
  const zoneIds = zones.map((row) => Number(row.id)).filter((zoneId) => !heldZones.has(zoneId));
  if (zoneIds.length) {
    await q(
      `update estimate_builder_zones set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
        where id = any($3::int[]) and user_id = $4 and project_id = $5`,
      [dx, dy, zoneIds, userId, projectId],
    );
  }
  const shells = zoneIds.length
    ? await q<{ id: number }>(
        `select id from estimate_builder_shells where zone_id = any($1::int[]) and user_id = $2 and project_id = $3`,
        [zoneIds, userId, projectId],
      )
    : [];
  const shellIds = shells.map((row) => Number(row.id)).filter((shellId) => !heldShells.has(shellId));
  if (!shellIds.length) return "";
  await q(
    `update estimate_builder_shells set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
      where id = any($3::int[]) and user_id = $4 and project_id = $5`,
    [dx, dy, shellIds, userId, projectId],
  );
  await shiftShellContents(q, userId, projectId, shellIds, dx, dy);
  return "";
}

export async function updateBuilderShellRecord(
  q: Query,
  input: {
    userId: string;
    projectId: number;
    shellId: number;
    name: string;
    shellType: string;
    zoneId: number;
    attributes: { key: string; value: string }[];
  },
): Promise<void> {
  const shellType = cleanShellType(input.shellType);
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new BuilderRuleError("Name the shell.");
  const rows = await q<{ id: number }>(
    `update estimate_builder_shells
        set name = $1, shell_type = $2, zone_id = $3, updated_at = now()
      where id = $4 and user_id = $5 and project_id = $6
        and zone_id in (select id from estimate_builder_zones where user_id = $5 and project_id = $6)
      returning id`,
    [name, shellType, input.zoneId, input.shellId, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That shell is not on this estimate.");
  const attributes = cleanShellAttributes(input.attributes);
  await q(`delete from estimate_builder_shell_attrs where shell_id = $1`, [input.shellId]);
  for (let index = 0; index < attributes.length; index += 1) {
    const row = attributes[index];
    if (!row) continue;
    await q(
      `insert into estimate_builder_shell_attrs (shell_id, slot, attr_key, attr_value) values ($1, $2, $3, $4)`,
      [input.shellId, index + 1, row.key, row.value],
    );
  }
}

export async function updateBuilderZoneRecord(
  q: Query,
  input: { userId: string; projectId: number; zoneId: number; name: string; systemId: number },
): Promise<void> {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new BuilderRuleError("Name the zone.");
  const rows = await q<{ id: number }>(
    `update estimate_builder_zones
        set name = $1, system_id = $2, updated_at = now()
      where id = $3 and user_id = $4 and project_id = $5
        and system_id in (select id from estimate_builder_systems where user_id = $4 and project_id = $5 and id = $2)
      returning id`,
    [name, input.systemId, input.zoneId, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That zone is not on this estimate.");
}

export async function updateBuilderSystemRecord(
  q: Query,
  input: { userId: string; projectId: number; systemId: number; name: string; areaId: number },
): Promise<void> {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new BuilderRuleError("Name the system.");
  const rows = await q<{ id: number }>(
    `update estimate_builder_systems
        set name = $1, area_id = $2, updated_at = now()
      where id = $3 and user_id = $4 and project_id = $5
        and area_id in (select id from estimate_builder_areas where user_id = $4 and project_id = $5 and id = $2)
      returning id`,
    [name, input.areaId, input.systemId, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That system is not on this estimate.");
}

export async function updateBuilderAreaRecord(
  q: Query,
  input: { userId: string; projectId: number; areaId: number; name: string },
): Promise<void> {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new BuilderRuleError("Name the area.");
  const rows = await q<{ id: number }>(
    `update estimate_builder_areas set name = $1, updated_at = now()
      where id = $2 and user_id = $3 and project_id = $4 returning id`,
    [name, input.areaId, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That area is not on this estimate.");
}

export async function createBuilderContainer(
  q: Query,
  input: { userId: string; projectId: number; kind: "area" | "system" | "zone"; parentId?: number; name?: string },
): Promise<void> {
  if (input.kind === "area") {
    const name = input.name?.trim().slice(0, 80) || (await nextContainerName(q, "estimate_builder_areas", input, "Area"));
    const spot = await q<{ x: number }>(
      `select coalesce(max(pos_x), 0) + 360 as x from estimate_builder_areas where user_id = $1 and project_id = $2`,
      [input.userId, input.projectId],
    );
    await q(
      `insert into estimate_builder_areas (user_id, project_id, name, pos_x, pos_y, sort_order) values ($1, $2, $3, $4, 24, 0)`,
      [input.userId, input.projectId, name, Number(spot[0]?.x) || 24],
    );
    return;
  }
  if (input.kind === "system") {
    if (!input.parentId) throw new BuilderRuleError("Pick an area for the system.");
    const name = input.name?.trim().slice(0, 80) || (await nextContainerName(q, "estimate_builder_systems", input, "System"));
    await q(
      `insert into estimate_builder_systems (user_id, project_id, area_id, name, pos_x, pos_y, sort_order)
       select $1, $2, id, $3, pos_x + 32, pos_y + 48, 0
         from estimate_builder_areas
        where id = $4 and user_id = $1 and project_id = $2`,
      [input.userId, input.projectId, name, input.parentId],
    );
    return;
  }
  if (!input.parentId) throw new BuilderRuleError("Pick a system for the zone.");
  const name = input.name?.trim().slice(0, 80) || (await nextContainerName(q, "estimate_builder_zones", input, "Zone"));
  await q(
    `insert into estimate_builder_zones (user_id, project_id, system_id, name, pos_x, pos_y, sort_order)
     select $1, $2, id, $3, pos_x + 24, pos_y + 48, 0
       from estimate_builder_systems
      where id = $4 and user_id = $1 and project_id = $2`,
    [input.userId, input.projectId, name, input.parentId],
  );
}

/** "Shell 1", "Shell 2", ...: the first number not already used by a shell or an estimate section. */
export function nextShellName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  let n = 1;
  while (used.has(`shell ${n}`)) n += 1;
  return `Shell ${n}`;
}

/**
 * One shell, made directly. Small jobs need a single shell, not an area,
 * system, and zone first. Reuses a zone when one exists (the one asked for, or
 * the first). Otherwise it reuses the first system or area and makes only what
 * is missing: Area 1, System 1, Zone 1. The shell name becomes the estimate
 * section name when the builder is saved.
 */
export async function createBuilderShell(
  q: Query,
  input: { userId: string; projectId: number; zoneId?: number | null; name?: string },
): Promise<number> {
  const scope = [input.userId, input.projectId];
  let zoneId = 0;
  if (input.zoneId != null && input.zoneId > 0) {
    const rows = await q<{ id: number }>(
      `select id from estimate_builder_zones where id = $1 and user_id = $2 and project_id = $3`,
      [input.zoneId, ...scope],
    );
    if (!rows[0]) throw new BuilderRuleError("That zone is not on this estimate.");
    zoneId = Number(rows[0].id);
  } else {
    const zones = await q<{ id: number }>(
      `select id from estimate_builder_zones where user_id = $1 and project_id = $2 order by sort_order, id limit 1`,
      scope,
    );
    zoneId = Number(zones[0]?.id) || 0;
  }
  if (!zoneId) {
    const systems = await q<{ id: number; pos_x: number; pos_y: number }>(
      `select id, pos_x, pos_y from estimate_builder_systems where user_id = $1 and project_id = $2 order by sort_order, id limit 1`,
      scope,
    );
    let systemId = Number(systems[0]?.id) || 0;
    let systemX = Number(systems[0]?.pos_x) || 0;
    let systemY = Number(systems[0]?.pos_y) || 0;
    if (!systemId) {
      const areas = await q<{ id: number; pos_x: number; pos_y: number }>(
        `select id, pos_x, pos_y from estimate_builder_areas where user_id = $1 and project_id = $2 order by sort_order, id limit 1`,
        scope,
      );
      let areaId = Number(areas[0]?.id) || 0;
      let areaX = Number(areas[0]?.pos_x) || 0;
      let areaY = Number(areas[0]?.pos_y) || 0;
      if (!areaId) {
        areaX = 24;
        areaY = 24;
        areaId = await insertReturning(
          q,
          `insert into estimate_builder_areas (user_id, project_id, name, pos_x, pos_y, sort_order)
           values ($1, $2, 'Area 1', $3, $4, 0) returning id`,
          [...scope, areaX, areaY],
        );
      }
      systemX = areaX + 32;
      systemY = areaY + 48;
      systemId = await insertReturning(
        q,
        `insert into estimate_builder_systems (user_id, project_id, area_id, name, pos_x, pos_y, sort_order)
         values ($1, $2, $3, 'System 1', $4, $5, 0) returning id`,
        [...scope, areaId, systemX, systemY],
      );
    }
    zoneId = await insertReturning(
      q,
      `insert into estimate_builder_zones (user_id, project_id, system_id, name, pos_x, pos_y, sort_order)
       values ($1, $2, $3, 'Zone 1', $4, $5, 0) returning id`,
      [...scope, systemId, systemX + 24, systemY + 48],
    );
  }
  const names = await q<{ name: string }>(
    `select name from estimate_builder_shells where user_id = $1 and project_id = $2
     union all
     select name from estimate_sections where project_id = $2`,
    scope,
  );
  const typed = input.name?.trim().slice(0, 80) ?? "";
  const name = typed || nextShellName(names.map((row) => row.name ?? ""));
  const order = await q<{ n: number }>(
    `select coalesce(max(sort_order) + 1, 0) as n from estimate_builder_shells where user_id = $1 and project_id = $2`,
    scope,
  );
  return insertReturning(
    q,
    `insert into estimate_builder_shells (user_id, project_id, zone_id, name, shell_type, pos_x, pos_y, sort_order)
     values ($1, $2, $3, $4, 'conveyor', 48, 48, $5) returning id`,
    [...scope, zoneId, name, Number(order[0]?.n) || 0],
  );
}

export async function deleteBuilderContainer(
  q: Query,
  input: { userId: string; projectId: number; kind: "area" | "system" | "zone" | "shell"; id: number; confirm?: boolean },
): Promise<void> {
  const shells = await subtreeShellIds(q, input);
  const items = shells.length
    ? await q<{ id: number }>(
        `select id from estimate_builder_items
          where user_id = $1 and project_id = $2 and shell_id = any($3::int[])`,
        [input.userId, input.projectId, shells],
      )
    : [];
  const occupied = shells.length > 0 && input.kind !== "shell" ? shells.length : items.length;
  const childFrames = await childFrameCount(q, input);
  if ((occupied > 0 || childFrames > 0) && !input.confirm) {
    throw new BuilderRuleError("Confirm the delete first. Nothing was deleted.");
  }
  const itemIds = items.map((row) => Number(row.id));
  if (itemIds.length) {
    await q(
      `update line_items set builder_item_id = null
        where user_id = $1 and project_id = $2 and builder_item_id = any($3::int[])
          and coalesce(purchased, false) = true`,
      [input.userId, input.projectId, itemIds],
    );
    await q(
      `delete from line_items
        where user_id = $1 and project_id = $2 and builder_item_id = any($3::int[])
          and coalesce(purchased, false) = false`,
      [input.userId, input.projectId, itemIds],
    );
    await q(
      `delete from estimate_builder_items
        where user_id = $1 and project_id = $2 and id = any($3::int[])`,
      [input.userId, input.projectId, itemIds],
    );
  }
  const table =
    input.kind === "area"
      ? "estimate_builder_areas"
      : input.kind === "system"
        ? "estimate_builder_systems"
        : input.kind === "zone"
          ? "estimate_builder_zones"
          : "estimate_builder_shells";
  await deleteOwned(q, table, input);
}

export async function addFlowLink(
  q: Query,
  input: { userId: string; projectId: number; kind: "shell" | "system"; fromId: number; toId: number },
): Promise<void> {
  if (input.fromId === input.toId) throw new BuilderRuleError("Draw the line to a different one.");
  await insertFlow(q, input, input.kind, input.fromId, input.toId);
}

export async function removeFlowLink(
  q: Query,
  input: { userId: string; projectId: number; linkId: number },
): Promise<void> {
  const rows = await q<{ id: number }>(
    `delete from estimate_builder_flow_links where id = $1 and user_id = $2 and project_id = $3 returning id`,
    [input.linkId, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That flow link is not on this estimate.");
}

export async function addMuscleLink(
  q: Query,
  input: { userId: string; projectId: number; fromId: number; toId: number; complementPct: unknown },
): Promise<void> {
  const parsed = parseComplementPct(input.complementPct);
  if (!parsed.ok) throw new BuilderRuleError(parsed.error);
  if (input.fromId === input.toId) throw new BuilderRuleError("Link two different muscles.");
  const muscles = await q<{ id: number }>(
    `select id from estimate_builder_muscles where user_id = $1 and project_id = $2 and id = any($3::int[])`,
    [input.userId, input.projectId, [input.fromId, input.toId]],
  );
  if (muscles.length !== 2) throw new BuilderRuleError("That muscle is not on this estimate.");
  try {
    await q(
      `insert into estimate_builder_muscle_links (user_id, project_id, from_muscle_id, to_muscle_id, complement_pct)
       values ($1, $2, $3, $4, $5)`,
      [input.userId, input.projectId, input.fromId, input.toId, parsed.pct],
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (/unique|duplicate|check/i.test(message)) throw new BuilderRuleError("That muscle link is already drawn.");
    throw err;
  }
}

export async function removeMuscleLink(
  q: Query,
  input: { userId: string; projectId: number; linkId: number },
): Promise<void> {
  const rows = await q<{ id: number }>(
    `delete from estimate_builder_muscle_links where id = $1 and user_id = $2 and project_id = $3 returning id`,
    [input.linkId, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That muscle link is not on this estimate.");
}

export async function writeLocalLabor(
  q: Query,
  input: {
    userId: string;
    projectId: number;
    itemId: number;
    laborKey: string;
    source: "bucket" | "standalone";
    hours: number;
  },
): Promise<void> {
  const column = localLaborColumn(input.laborKey, input.source);
  if (!column) throw new BuilderRuleError("That labor type is not stored on the line.");
  const hours = Number(input.hours);
  if (!Number.isFinite(hours) || hours < 0) throw new BuilderRuleError("Hours stay at zero or more.");
  const value = column === "qty" ? coerceQty(hours) : Math.round(hours * 10000) / 10000;
  const lineSql = `update line_items set ${column} = $1
      where builder_item_id = $2 and user_id = $3 and project_id = $4 and coalesce(purchased, false) = false`;
  assertEstimateLocalWrite(lineSql);
  await q(lineSql, [value, input.itemId, input.userId, input.projectId]);
  if (column === "qty") {
    const itemSql = `update estimate_builder_items set qty = $1, updated_at = now() where id = $2 and user_id = $3 and project_id = $4`;
    assertEstimateLocalWrite(itemSql);
    await q(itemSql, [value, input.itemId, input.userId, input.projectId]);
  }
  await q(
    `update estimate_builder_muscle_entries e
        set hours = $1, qty = case when $2::boolean then $1 else e.qty end
       from estimate_builder_muscles m
      where e.muscle_id = m.id
        and e.item_id = $3
        and m.labor_key = $4
        and m.user_id = $5
        and m.project_id = $6
        and e.source = $7`,
    [value, column === "qty", input.itemId, input.laborKey, input.userId, input.projectId, input.source],
  );
}

/**
 * Put each loaded line in the shell for its estimate section. Items already on
 * the canvas move. Estimate lines are not updated. A second pass does not add
 * another copy. A shell with nothing left in it is removed.
 */
export async function reseatLoadedShells(
  q: Query,
  input: { userId: string; projectId: number },
): Promise<void> {
  const sections = await q<{ id: number; name: string; sort_order: number }>(
    `select id, name, sort_order from estimate_sections where project_id = $1 order by sort_order, id`,
    [input.projectId],
  );
  const sectionList = sections.map((row) => ({
    id: Number(row.id),
    name: row.name ?? "",
    sortOrder: Number(row.sort_order) || 0,
  }));
  const zone = await q<{ id: number }>(
    `select id from estimate_builder_zones where user_id = $1 and project_id = $2 order by sort_order, id limit 1`,
    [input.userId, input.projectId],
  );
  const zoneId = Number(zone[0]?.id);
  if (!zoneId) return;
  const shells = await q<{ id: number; name: string; section_id: number | null; sort_order: number }>(
    `select id, name, section_id, sort_order from estimate_builder_shells where user_id = $1 and project_id = $2 order by sort_order, id`,
    [input.userId, input.projectId],
  );
  const shellRows = shells.map((row) => ({
    id: Number(row.id),
    name: row.name ?? "",
    sectionId: row.section_id == null ? null : Number(row.section_id),
    sortOrder: Number(row.sort_order) || 0,
  }));
  const items = await q<{
    id: number;
    shell_id: number | null;
    line_id: number | null;
    estimate_section_id: number | null;
    line_section: string | null;
  }>(
    `select i.id, i.shell_id, l.id as line_id, l.estimate_section_id, l.section as line_section
       from estimate_builder_items i
       left join line_items l on l.builder_item_id = i.id and l.project_id = i.project_id and l.user_id = i.user_id
      where i.user_id = $1 and i.project_id = $2
      order by i.id`,
    [input.userId, input.projectId],
  );
  for (const item of items) {
    if (item.line_id == null) continue;
    const resolved = shellForEstimateLine(
      { estimateSectionId: item.estimate_section_id == null ? null : Number(item.estimate_section_id), sectionText: item.line_section },
      sectionList,
    );
    const shellId = await ensureSectionShell(q, input, zoneId, shellRows, resolved);
    if (Number(item.shell_id) === shellId) {
      await q(
        `update estimate_builder_items set belongs_to = $1, updated_at = now()
          where id = $2 and user_id = $3 and project_id = $4 and belongs_to is distinct from $1`,
        [resolved.name, Number(item.id), input.userId, input.projectId],
      );
      continue;
    }
    await q(
      `update estimate_builder_items set shell_id = $1, belongs_to = $2, updated_at = now()
        where id = $3 and user_id = $4 and project_id = $5`,
      [shellId, resolved.name, Number(item.id), input.userId, input.projectId],
    );
    await moveItemMuscles(q, input, Number(item.id), shellId);
  }
  await q(
    `delete from estimate_builder_shells s
      where s.user_id = $1 and s.project_id = $2
        and not exists (
          select 1 from estimate_builder_items i
           where i.shell_id = s.id and i.user_id = s.user_id and i.project_id = s.project_id
        )`,
    [input.userId, input.projectId],
  );
  await ensureShellSeries(q, input);
}

async function ensureSectionShell(
  q: Query,
  input: { userId: string; projectId: number },
  zoneId: number,
  shells: { id: number; name: string; sectionId: number | null; sortOrder: number }[],
  resolved: { sectionId: number | null; name: string; sortOrder: number },
): Promise<number> {
  const found = shells.find((shell) =>
    resolved.sectionId != null
      ? shell.sectionId === resolved.sectionId
      : shell.sectionId == null && sectionNameKey(shell.name) === sectionNameKey(resolved.name),
  );
  if (found) return found.id;
  const id = await insertReturning(
    q,
    `insert into estimate_builder_shells (user_id, project_id, zone_id, section_id, name, shell_type, pos_x, pos_y, sort_order)
     values ($1, $2, $3, $4, $5, 'conveyor', 48, 48, $6) returning id`,
    [input.userId, input.projectId, zoneId, resolved.sectionId, resolved.name, resolved.sortOrder],
  );
  shells.push({ id, name: resolved.name, sectionId: resolved.sectionId, sortOrder: resolved.sortOrder });
  return id;
}

async function moveItemMuscles(
  q: Query,
  input: { userId: string; projectId: number },
  itemId: number,
  shellId: number,
): Promise<void> {
  const entries = await q<{ id: number; muscle_id: number; labor_key: string; label: string; shell_id: number }>(
    `select e.id, e.muscle_id, m.labor_key, m.label, m.shell_id
       from estimate_builder_muscle_entries e
       join estimate_builder_muscles m on m.id = e.muscle_id
      where e.item_id = $1 and m.user_id = $2 and m.project_id = $3`,
    [itemId, input.userId, input.projectId],
  );
  for (const entry of entries) {
    if (Number(entry.shell_id) === shellId) continue;
    const target = await q<{ id: number }>(
      `select id from estimate_builder_muscles
        where shell_id = $1 and labor_key = $2 and user_id = $3 and project_id = $4
        limit 1`,
      [shellId, entry.labor_key, input.userId, input.projectId],
    );
    let muscleId = Number(target[0]?.id);
    if (!muscleId) {
      muscleId = await insertReturning(
        q,
        `insert into estimate_builder_muscles (user_id, project_id, shell_id, labor_key, label, pos_x, pos_y)
         values ($1, $2, $3, $4, $5, 0, 0) returning id`,
        [input.userId, input.projectId, shellId, entry.labor_key, entry.label || entry.labor_key],
      );
    }
    await q(`update estimate_builder_muscle_entries set muscle_id = $1 where id = $2 and muscle_id = $3`, [
      muscleId,
      Number(entry.id),
      Number(entry.muscle_id),
    ]);
    await q(
      `delete from estimate_builder_muscles m
        where m.id = $1 and m.user_id = $2 and m.project_id = $3
          and not exists (select 1 from estimate_builder_muscle_entries e where e.muscle_id = m.id)`,
      [Number(entry.muscle_id), input.userId, input.projectId],
    );
  }
}

async function ensureShellSeries(q: Query, input: { userId: string; projectId: number }): Promise<void> {
  const shells = await q<{ id: number; sort_order: number }>(
    `select s.id, s.sort_order
       from estimate_builder_shells s
      where s.user_id = $1 and s.project_id = $2
        and exists (
          select 1 from estimate_builder_items i
           where i.shell_id = s.id and i.user_id = s.user_id and i.project_id = s.project_id
        )
      order by s.sort_order, s.id`,
    [input.userId, input.projectId],
  );
  await q(
    `delete from estimate_builder_flow_links where user_id = $1 and project_id = $2 and kind = 'shell'`,
    [input.userId, input.projectId],
  );
  for (let index = 0; index < shells.length - 1; index += 1) {
    const fromId = Number(shells[index]?.id);
    const toId = Number(shells[index + 1]?.id);
    if (!fromId || !toId) continue;
    await insertFlow(q, input, "shell", fromId, toId);
  }
}

async function loadHierarchyItems(q: Query, userId: string, projectId: number): Promise<LoadedRow[]> {
  return q<LoadedRow>(
    `select i.id,
            coalesce(nullif(l.section, ''), nullif(i.belongs_to, ''), '') as section_name,
            coalesce(i.part_number, '') as part_number,
            coalesce(i.name, '') as description,
            coalesce(i.unit, '') as unit,
            coalesce(i.unit_cost, 0) as unit_cost,
            coalesce(i.qty, 1) as qty,
            coalesce(i.load_amps, 0) as load_amps,
            coalesce(i.load_type, 'AC') as load_type,
            coalesce(i.power_zone, '') as power_zone,
            coalesce(l.sort_order, i.id) as sort_order,
            l.price_list,
            coalesce(l.eng_hours, 0) as eng_hours,
            coalesce(l.eng_ot_hours, 0) as eng_ot_hours,
            coalesce(l.shop_hours, 0) as shop_hours,
            coalesce(l.su_db_hours, 0) as su_db_hours,
            coalesce(l.su_db_ot_hours, 0) as su_db_ot_hours,
            coalesce(l.sb_hours, 0) as sb_hours,
            coalesce(l.sb_ot_hours, 0) as sb_ot_hours,
            coalesce(l.shop_wire_hours, 0) as shop_wire_hours,
            coalesce(p.section, '') as part_section,
            coalesce(p.part_type, '') as part_type,
            i.shell_id,
            l.estimate_section_id,
            l.id as line_id
       from estimate_builder_items i
       left join line_items l on l.builder_item_id = i.id and l.project_id = i.project_id and l.user_id = i.user_id
       left join parts p on p.id = i.part_id
      where i.user_id = $1 and i.project_id = $2
      order by coalesce(l.sort_order, i.id), i.id`,
    [userId, projectId],
  );
}

function toHierarchyItem(row: LoadedRow): HierarchyItem {
  const lineHours: LineHours = {
    ...emptyLineHours(),
    engHours: Number(row.eng_hours) || 0,
    engOtHours: Number(row.eng_ot_hours) || 0,
    shopHours: Number(row.shop_hours) || 0,
    suDbHours: Number(row.su_db_hours) || 0,
    suDbOtHours: Number(row.su_db_ot_hours) || 0,
    sbHours: Number(row.sb_hours) || 0,
    sbOtHours: Number(row.sb_ot_hours) || 0,
    shopWireHours: Number(row.shop_wire_hours) || 0,
  };
  return {
    id: Number(row.id),
    sortOrder: Number(row.sort_order) || 0,
    unit: row.unit ?? "",
    section: row.section_name ?? "",
    sectionName: row.section_name ?? "",
    sectionId: row.estimate_section_id == null ? null : Number(row.estimate_section_id),
    partSection: row.part_section ?? "",
    partType: row.part_type ?? "",
    priceList: row.price_list,
    partNumber: row.part_number ?? "",
    description: row.description ?? "",
    qty: Number(row.qty) || 1,
    unitCost: Number(row.unit_cost) || 0,
    loadAmps: Number(row.load_amps) || 0,
    loadType: parseLoadType(row.load_type),
    powerZone: row.power_zone ?? "",
    hours: lineHours,
  };
}

async function loadLaborNames(q: Query): Promise<string[]> {
  try {
    const rows = await q<{ name: string }>(
      `select distinct btrim(ti.name) as name
         from hour_labor_links h
         join tab_items ti on ti.id = h.tab_item_id
        where lower(ti.section) = 'labor' and btrim(ti.name) <> ''`,
    );
    return rows.map((row) => row.name).filter(Boolean);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (/does not exist|relation/i.test(message)) return [];
    throw err;
  }
}

async function insertMuscle(
  q: Query,
  input: { userId: string; projectId: number },
  shellId: number,
  laborKey: string,
  label: string,
  x: number,
  y: number,
  entries: MuscleEntry[],
): Promise<void> {
  const id = await insertReturning(q,
    `insert into estimate_builder_muscles (user_id, project_id, shell_id, labor_key, label, pos_x, pos_y)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [input.userId, input.projectId, shellId, laborKey, label, x, y],
  );
  for (const entry of entries) {
    await q(
      `insert into estimate_builder_muscle_entries (muscle_id, item_id, source, hours, qty, label)
       values ($1, $2, $3, $4, $5, $6)`,
      [id, entry.itemId, entry.source, entry.hours, entry.qty, entry.label],
    );
  }
}

async function writeChains(
  q: Query,
  userId: string,
  projectId: number,
  chains: readonly { fromId: number; toId: number }[],
): Promise<void> {
  if (!chains.length) return;
  const ids = [...new Set(chains.flatMap((link) => [link.fromId, link.toId]))];
  const rows = await q<{
    id: number;
    part_number: string;
    name: string;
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
  }>(
    `select id, part_number, name,
            receives_from_1, receives_from_2, receives_from_3, receives_from_4, receives_from_5,
            sends_to_1, sends_to_2, sends_to_3, sends_to_4, sends_to_5
       from estimate_builder_items
      where user_id = $1 and project_id = $2 and id = any($3::int[])`,
    [userId, projectId, ids],
  );
  const state = new Map(rows.map((row) => [Number(row.id), row]));
  const stored = await q<{ from_item_id: number; to_item_id: number }>(
    `select from_item_id, to_item_id from estimate_builder_links where user_id = $1 and project_id = $2`,
    [userId, projectId],
  );
  const existing: { fromId: number; toId: number }[] = stored.map((row) => ({
    fromId: Number(row.from_item_id),
    toId: Number(row.to_item_id),
  }));
  for (const chain of chains) {
    const from = state.get(chain.fromId);
    const to = state.get(chain.toId);
    if (!from || !to) continue;
    const planned = connectItems({
      fromId: chain.fromId,
      toId: chain.toId,
      fromLabel: itemLabel(from.part_number ?? "", from.name ?? ""),
      toLabel: itemLabel(to.part_number ?? "", to.name ?? ""),
      sends: padSlots([from.sends_to_1, from.sends_to_2, from.sends_to_3, from.sends_to_4, from.sends_to_5]),
      receives: padSlots([to.receives_from_1, to.receives_from_2, to.receives_from_3, to.receives_from_4, to.receives_from_5]),
      existing,
    });
    if (!planned.ok) continue;
    const sendCol = SEND[planned.fromSlot - 1];
    const receiveCol = RECEIVE[planned.toSlot - 1];
    if (!sendCol || !receiveCol) continue;
    try {
      await q(
        `insert into estimate_builder_links (user_id, project_id, from_item_id, to_item_id, from_slot, to_slot)
         values ($1, $2, $3, $4, $5, $6)`,
        [userId, projectId, chain.fromId, chain.toId, planned.fromSlot, planned.toSlot],
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (/unique|duplicate/i.test(message)) continue;
      throw err;
    }
    await q(
      `update estimate_builder_items set ${sendCol} = $1, updated_at = now() where id = $2 and user_id = $3 and project_id = $4`,
      [planned.sends[planned.fromSlot - 1], chain.fromId, userId, projectId],
    );
    await q(
      `update estimate_builder_items set ${receiveCol} = $1, updated_at = now() where id = $2 and user_id = $3 and project_id = $4`,
      [planned.receives[planned.toSlot - 1], chain.toId, userId, projectId],
    );
    from[sendCol] = planned.sends[planned.fromSlot - 1] ?? "";
    to[receiveCol] = planned.receives[planned.toSlot - 1] ?? "";
    existing.push({ fromId: chain.fromId, toId: chain.toId });
  }
}

async function insertFlow(
  q: Query,
  input: { userId: string; projectId: number },
  kind: "shell" | "system",
  fromId: number,
  toId: number,
): Promise<void> {
  const sql =
    kind === "shell"
      ? `insert into estimate_builder_flow_links (user_id, project_id, kind, from_shell_id, to_shell_id)
         values ($1, $2, 'shell', $3, $4)`
      : `insert into estimate_builder_flow_links (user_id, project_id, kind, from_system_id, to_system_id)
         values ($1, $2, 'system', $3, $4)`;
  try {
    await q(sql, [input.userId, input.projectId, fromId, toId]);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (/unique|duplicate/i.test(message)) return;
    throw err;
  }
}

async function applyFlowDecision(
  q: Query,
  input: {
    userId: string;
    projectId: number;
    kind: "shell" | "system";
    decision: { unlinkIds: string[]; linkFrom: string | null; linkTo: string | null };
  },
): Promise<void> {
  if (input.decision.unlinkIds.length) {
    await q(
      `delete from estimate_builder_flow_links where user_id = $1 and project_id = $2 and id = any($3::int[])`,
      [input.userId, input.projectId, input.decision.unlinkIds.map(Number)],
    );
  }
  if (input.decision.linkFrom && input.decision.linkTo) {
    await insertFlow(q, input, input.kind, Number(input.decision.linkFrom), Number(input.decision.linkTo));
  }
}

async function shiftShellContents(q: Query, userId: string, projectId: number, shellIds: number[], dx: number, dy: number): Promise<void> {
  if (!shellIds.length || (dx === 0 && dy === 0)) return;
  await q(
    `update estimate_builder_items set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
      where shell_id = any($3::int[]) and user_id = $4 and project_id = $5`,
    [dx, dy, shellIds, userId, projectId],
  );
  await q(
    `update estimate_builder_muscles set pos_x = pos_x + $1, pos_y = pos_y + $2, updated_at = now()
      where shell_id = any($3::int[]) and user_id = $4 and project_id = $5`,
    [dx, dy, shellIds, userId, projectId],
  );
}

async function insertReturning(q: Query, sql: string, params: unknown[]): Promise<number> {
  const rows = await q<{ id: number }>(sql, params);
  const id = Number(rows[0]?.id);
  if (!id) throw new BuilderRuleError("Could not save that builder frame.");
  return id;
}

const ADOPT_HOURS: readonly { column: string; key: string }[] = [
  { column: "eng_hours", key: "eng" },
  { column: "eng_ot_hours", key: "eng_ot" },
  { column: "shop_hours", key: "shop" },
  { column: "su_db_hours", key: "su_db" },
  { column: "su_db_ot_hours", key: "su_db_ot" },
  { column: "sb_hours", key: "sb" },
  { column: "sb_ot_hours", key: "sb_ot" },
  { column: "shop_wire_hours", key: "shop_wire" },
];

type AdoptLine = {
  id: number;
  estimate_section_id: number | null;
  builder_item_id: number | null;
  part_number: string;
  description: string;
  qty: number;
  unit: string;
  unit_cost: number;
  purchased: boolean;
  eng_hours: number;
  eng_ot_hours: number;
  shop_hours: number;
  su_db_hours: number;
  su_db_ot_hours: number;
  sb_hours: number;
  sb_ot_hours: number;
  shop_wire_hours: number;
};

/**
 * Puts one estimate line into this shell's builder copy. A second call leaves
 * the line and every other line alone. Only this line's builder link is written.
 */
export async function adoptShellEstimateLine(
  q: Query,
  input: { userId: string; catalogUserId: string; projectId: number; shellId: number; lineId: number },
): Promise<void> {
  const shells = await q<{ id: number; name: string; section_id: number | null }>(
    `select id, name, section_id from estimate_builder_shells where id = $1 and user_id = $2 and project_id = $3`,
    [input.shellId, input.userId, input.projectId],
  );
  const shell = shells[0];
  if (!shell) throw new BuilderRuleError("That shell is not on this estimate.");
  const sectionId = shell.section_id == null ? null : Number(shell.section_id);
  if (sectionId == null) throw new BuilderRuleError("This shell has no estimate section.");

  const lines = await q<AdoptLine>(
    `select id, estimate_section_id, builder_item_id,
            coalesce(part_number, '') as part_number,
            coalesce(description, '') as description,
            coalesce(qty, 1) as qty,
            coalesce(unit, 'ea') as unit,
            coalesce(unit_cost, 0) as unit_cost,
            coalesce(purchased, false) as purchased,
            coalesce(eng_hours, 0) as eng_hours,
            coalesce(eng_ot_hours, 0) as eng_ot_hours,
            coalesce(shop_hours, 0) as shop_hours,
            coalesce(su_db_hours, 0) as su_db_hours,
            coalesce(su_db_ot_hours, 0) as su_db_ot_hours,
            coalesce(sb_hours, 0) as sb_hours,
            coalesce(sb_ot_hours, 0) as sb_ot_hours,
            coalesce(shop_wire_hours, 0) as shop_wire_hours
       from line_items
      where id = $1 and user_id = $2 and project_id = $3`,
    [input.lineId, input.userId, input.projectId],
  );
  const line = lines[0];
  if (!line) throw new BuilderRuleError("That line is not on this estimate.");
  if (line.purchased === true) throw new BuilderRuleError("That line is purchased.");
  if (Number(line.estimate_section_id) !== sectionId) {
    throw new BuilderRuleError("That line is not in this shell's section.");
  }
  if (line.builder_item_id != null) {
    const owned = await q<{ id: number; shell_id: number | null }>(
      `select id, shell_id from estimate_builder_items where id = $1 and user_id = $2 and project_id = $3`,
      [Number(line.builder_item_id), input.userId, input.projectId],
    );
    const item = owned[0];
    if (item && Number(item.shell_id) === input.shellId) return;
    throw new BuilderRuleError("That line is already on the builder.");
  }

  const partNumber = String(line.part_number ?? "").trim();
  let partId: number | null = null;
  let assembly = false;
  if (partNumber) {
    const parts = await q<{ id: number; is_assembly: boolean }>(
      `select id, coalesce(is_assembly, false) as is_assembly
         from parts
        where user_id = $1 and lower(btrim(part_number)) = lower($2)
        order by id
        limit 1`,
      [input.catalogUserId, partNumber],
    );
    if (parts[0]) {
      partId = Number(parts[0].id);
      assembly = parts[0].is_assembly === true || String(parts[0].is_assembly) === "t";
    }
  }

  const qty = coerceQty(line.qty);
  const made = await q<{ id: number }>(
    `insert into estimate_builder_items (
       user_id, project_id, shell_id, part_id, source_kind, part_number, name, unit, unit_cost, qty, belongs_to
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id`,
    [
      input.userId,
      input.projectId,
      input.shellId,
      partId,
      assembly ? "assembly" : "part",
      partNumber.slice(0, 80),
      String(line.description ?? "").trim().slice(0, 200),
      String(line.unit ?? "").trim().slice(0, 20) || "ea",
      Number(line.unit_cost) || 0,
      qty,
      String(shell.name ?? "").trim().slice(0, 80) || "Section",
    ],
  );
  const itemId = Number(made[0]?.id);
  if (!itemId) throw new BuilderRuleError("Could not add that line to the shell.");

  const claimed = await q<{ id: number }>(
    `update line_items
        set builder_item_id = $1
      where id = $2 and user_id = $3 and project_id = $4
        and estimate_section_id = $5
        and builder_item_id is null
        and coalesce(purchased, false) = false
      returning id`,
    [itemId, input.lineId, input.userId, input.projectId, sectionId],
  );
  if (!claimed[0]) {
    await q(`delete from estimate_builder_items where id = $1 and user_id = $2 and project_id = $3`, [
      itemId,
      input.userId,
      input.projectId,
    ]);
    throw new BuilderRuleError("That line changed before it could be added to the shell.");
  }
  await writeAdoptedLabor(q, input, itemId, qty, line);
}

async function writeAdoptedLabor(
  q: Query,
  input: { userId: string; projectId: number; shellId: number },
  itemId: number,
  qty: number,
  line: AdoptLine,
): Promise<void> {
  const hours = line as AdoptLine & Record<string, number>;
  const label = (String(line.part_number || line.description || "Item")).slice(0, 80);
  for (const field of ADOPT_HOURS) {
    const per = roundHours(Number(hours[field.column]) || 0);
    if (!(per > 0)) continue;
    const total = roundHours(qty * per);
    const muscle = await q<{ id: number }>(
      `insert into estimate_builder_muscles (user_id, project_id, shell_id, labor_key, label, pos_x, pos_y)
       values ($1, $2, $3, $4, $5, 0, 0)
       on conflict (shell_id, labor_key) do update set label = excluded.label
       returning id`,
      [input.userId, input.projectId, input.shellId, field.key, laborTypeLabel(field.key)],
    );
    const muscleId = Number(muscle[0]?.id);
    if (!muscleId) continue;
    await q(
      `insert into estimate_builder_muscle_entries (muscle_id, item_id, source, hours, qty, label)
       values ($1, $2, 'bucket', $3, $4, $5)
       on conflict (muscle_id, item_id) do nothing`,
      [muscleId, itemId, total, qty, label],
    );
  }
}

async function nextContainerName(
  q: Query,
  table: "estimate_builder_areas" | "estimate_builder_systems" | "estimate_builder_zones",
  input: { userId: string; projectId: number },
  label: string,
): Promise<string> {
  const rows = await q<{ n: number }>(
    `select count(*)::int as n from ${table} where user_id = $1 and project_id = $2`,
    [input.userId, input.projectId],
  );
  return `${label} ${Number(rows[0]?.n || 0) + 1}`;
}

async function deleteOwned(
  q: Query,
  table: "estimate_builder_areas" | "estimate_builder_systems" | "estimate_builder_zones" | "estimate_builder_shells",
  input: { userId: string; projectId: number; id: number },
): Promise<void> {
  const rows = await q<{ id: number }>(
    `delete from ${table} where id = $1 and user_id = $2 and project_id = $3 returning id`,
    [input.id, input.userId, input.projectId],
  );
  if (!rows[0]) throw new BuilderRuleError("That frame is not on this estimate.");
}

const FRAME_TABLE = {
  area: "estimate_builder_areas",
  system: "estimate_builder_systems",
  zone: "estimate_builder_zones",
  shell: "estimate_builder_shells",
} as const;

async function reparentFrame(
  q: Query,
  input: { userId: string; projectId: number; kind: "area" | "system" | "zone" | "shell"; id: number; parentId?: number | null },
): Promise<void> {
  const parentId = input.parentId;
  if (parentId == null || parentId <= 0 || input.kind === "area") return;
  const sql =
    input.kind === "system"
      ? `update estimate_builder_systems set area_id = $1, updated_at = now()
          where id = $2 and user_id = $3 and project_id = $4
            and exists (select 1 from estimate_builder_areas where id = $1 and user_id = $3 and project_id = $4)
          returning id`
      : input.kind === "zone"
        ? `update estimate_builder_zones set system_id = $1, updated_at = now()
            where id = $2 and user_id = $3 and project_id = $4
              and exists (select 1 from estimate_builder_systems where id = $1 and user_id = $3 and project_id = $4)
            returning id`
        : `update estimate_builder_shells set zone_id = $1, updated_at = now()
            where id = $2 and user_id = $3 and project_id = $4
              and exists (select 1 from estimate_builder_zones where id = $1 and user_id = $3 and project_id = $4)
            returning id`;
  const rows = await q<{ id: number }>(sql, [parentId, input.id, input.userId, input.projectId]);
  if (!rows[0]) throw new BuilderRuleError("That frame cannot move there.");
}

async function subtreeShellIds(
  q: Query,
  input: { userId: string; projectId: number; kind: "area" | "system" | "zone" | "shell"; id: number },
): Promise<number[]> {
  const sql =
    input.kind === "shell"
      ? `select id from estimate_builder_shells where id = $1 and user_id = $2 and project_id = $3`
      : input.kind === "zone"
        ? `select id from estimate_builder_shells where zone_id = $1 and user_id = $2 and project_id = $3`
        : input.kind === "system"
          ? `select s.id from estimate_builder_shells s
              join estimate_builder_zones z on z.id = s.zone_id
             where z.system_id = $1 and s.user_id = $2 and s.project_id = $3`
          : `select s.id from estimate_builder_shells s
              join estimate_builder_zones z on z.id = s.zone_id
              join estimate_builder_systems y on y.id = z.system_id
             where y.area_id = $1 and s.user_id = $2 and s.project_id = $3`;
  const rows = await q<{ id: number }>(sql, [input.id, input.userId, input.projectId]);
  return rows.map((row) => Number(row.id));
}

async function childFrameCount(
  q: Query,
  input: { userId: string; projectId: number; kind: "area" | "system" | "zone" | "shell"; id: number },
): Promise<number> {
  if (input.kind === "shell") return 0;
  const sql =
    input.kind === "area"
      ? `select count(*)::int as n from estimate_builder_systems where area_id = $1 and user_id = $2 and project_id = $3`
      : input.kind === "system"
        ? `select count(*)::int as n from estimate_builder_zones where system_id = $1 and user_id = $2 and project_id = $3`
        : `select count(*)::int as n from estimate_builder_shells where zone_id = $1 and user_id = $2 and project_id = $3`;
  const rows = await q<{ n: number }>(sql, [input.id, input.userId, input.projectId]);
  return Number(rows[0]?.n) || 0;
}

/**
 * Writes the settled picture back. Pinned frames in `still` stay where they
 * are. Width and height are left alone, so auto-fit stays null.
 */
export async function writeSettledPositions(
  q: Query,
  userId: string,
  projectId: number,
  still: readonly StillRef[] = [],
  anchorId: string | null = null,
): Promise<void> {
  const structure = await loadBuilderHierarchy(q, userId, projectId);
  const before = new Map<string, { x: number; y: number }>();
  for (const area of structure.areas) before.set(`area-${area.id}`, { x: area.x, y: area.y });
  for (const system of structure.systems) before.set(`system-${system.id}`, { x: system.x, y: system.y });
  for (const zone of structure.zones) before.set(`zone-${zone.id}`, { x: zone.x, y: zone.y });
  for (const shell of structure.shells) before.set(`shell-${shell.id}`, { x: shell.x, y: shell.y });
  const boxes = layoutBoardFrames({
    areas: structure.areas,
    systems: structure.systems,
    zones: structure.zones,
    shells: structure.shells,
    flowLinks: structure.flowLinks.filter((link) => link.kind === "shell").map((link) => ({ fromId: link.fromId, toId: link.toId })),
    items: [],
    muscles: [],
    anchorId,
  });
  const held = new Set(still.map((row) => `${row.kind}-${row.id}`));
  for (const box of boxes) {
    if (held.has(box.id)) continue;
    const prior = before.get(box.id);
    if (!prior || (prior.x === box.x && prior.y === box.y)) continue;
    const table = FRAME_TABLE[box.kind];
    await q(
      `update ${table} set pos_x = $1, pos_y = $2, updated_at = now()
        where id = $3 and user_id = $4 and project_id = $5`,
      [box.x, box.y, box.refId, userId, projectId],
    );
    if (box.kind === "shell") await shiftShellContents(q, userId, projectId, [box.refId], box.x - prior.x, box.y - prior.y);
  }
}

export async function resizeBuilderFrame(
  q: Query,
  input: {
    userId: string;
    projectId: number;
    kind: "area" | "system" | "zone";
    id: number;
    x: unknown;
    y: unknown;
    width: unknown;
    height: unknown;
    autoFit: boolean;
  },
): Promise<void> {
  const structure = await loadBuilderHierarchy(q, input.userId, input.projectId);
  const rows = input.kind === "area" ? structure.areas : input.kind === "system" ? structure.systems : structure.zones;
  if (!rows.some((row) => row.id === input.id)) throw new BuilderRuleError("That frame is not on this estimate.");
  const table = FRAME_TABLE[input.kind];
  if (input.autoFit) {
    const cleared = await q<{ id: number }>(
      `update ${table} set width = null, height = null, updated_at = now()
        where id = $1 and user_id = $2 and project_id = $3
        returning id`,
      [input.id, input.userId, input.projectId],
    );
    if (!cleared[0]) throw new BuilderRuleError("That frame is not on this estimate.");
    return;
  }
  const boxes = layoutBoardFrames({
    areas: structure.areas,
    systems: structure.systems,
    zones: structure.zones,
    shells: structure.shells,
    flowLinks: structure.flowLinks.filter((link) => link.kind === "shell").map((link) => ({ fromId: link.fromId, toId: link.toId })),
    items: [],
    muscles: [],
    anchorId: `${input.kind}-${input.id}`,
  });
  const self = boxes.find((box) => box.kind === input.kind && box.refId === input.id);
  if (!self) throw new BuilderRuleError("That frame is not on this estimate.");
  const kids = boxes.filter((box) => box.parentId === self.id);
  const empty = EMPTY_FRAME[input.kind];
  const min = contentMinimum(kids, FRAME_PAD, FRAME_HEAD, empty);
  const point = placePoint(input.x, input.y);
  const width = Number(input.width);
  const height = Number(input.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new BuilderRuleError("Set a width and a height, or use auto-fit.");
  }
  const clamped = clampToContents({ x: point.x, y: point.y, w: width, h: height }, kids, FRAME_PAD, FRAME_HEAD, min.minW, min.minH);
  const saved = await q<{ id: number }>(
    `update ${table} set pos_x = $1, pos_y = $2, width = $3, height = $4, updated_at = now()
      where id = $5 and user_id = $6 and project_id = $7
      returning id`,
    [clamped.x, clamped.y, clamped.w, clamped.h, input.id, input.userId, input.projectId],
  );
  if (!saved[0]) throw new BuilderRuleError("That frame is not on this estimate.");
}

/**
 * Deep copy of one frame and everything inside it. The caller runs this in
 * one transaction. A paste is not a major import: this does not spend a
 * step-up grant. New lines are unpurchased and do not keep who bought the
 * original or when.
 */
export async function applyBuilderCopy(
  q: Query,
  input: {
    userId: string;
    projectId: number;
    kind: FrameKind;
    id: number;
    dx: number;
    dy: number;
    target?: { kind: "canvas" | FrameKind; id: number | null };
  },
): Promise<{ rootKind: FrameKind; rootId: number }> {
  const board = await loadCopyBoard(q, input.userId, input.projectId);
  const planned = planDeepCopy(board, input);
  if (!planned.ok) throw new BuilderRuleError(planned.error);
  const plan = planned.plan;
  if (plan.totalCents !== plan.sourceCents) {
    throw new BuilderRuleError("The copy total did not match. Nothing was copied.");
  }
  const areaIds = new Map<number, number>();
  const systemIds = new Map<number, number>();
  const zoneIds = new Map<number, number>();
  const shellIds = new Map<number, number>();
  const itemIds = new Map<number, number>();
  const muscleIds = new Map<number, number>();
  const live = (id: number, map: Map<number, number>) => (id < 0 ? (map.get(id) ?? null) : id);

  for (const area of plan.areas) {
    const id = await insertReturning(
      q,
      `insert into estimate_builder_areas (user_id, project_id, name, pos_x, pos_y, sort_order, width, height)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [input.userId, input.projectId, area.name, area.x, area.y, area.sortOrder, area.width, area.height],
    );
    areaIds.set(area.id, id);
  }
  for (const system of plan.systems) {
    const areaId = live(system.areaId, areaIds);
    if (areaId == null) throw new BuilderRuleError("That area is not on this estimate.");
    const id = await insertReturning(
      q,
      `insert into estimate_builder_systems (user_id, project_id, area_id, name, pos_x, pos_y, sort_order, width, height)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [input.userId, input.projectId, areaId, system.name, system.x, system.y, system.sortOrder, system.width, system.height],
    );
    systemIds.set(system.id, id);
  }
  for (const zone of plan.zones) {
    const systemId = live(zone.systemId, systemIds);
    if (systemId == null) throw new BuilderRuleError("That system is not on this estimate.");
    const id = await insertReturning(
      q,
      `insert into estimate_builder_zones (user_id, project_id, system_id, name, pos_x, pos_y, sort_order, width, height)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [input.userId, input.projectId, systemId, zone.name, zone.x, zone.y, zone.sortOrder, zone.width, zone.height],
    );
    zoneIds.set(zone.id, id);
  }
  for (const shell of plan.shells) {
    const zoneId = live(shell.zoneId, zoneIds);
    if (zoneId == null) throw new BuilderRuleError("That zone is not on this estimate.");
    const id = await insertReturning(
      q,
      `insert into estimate_builder_shells (
         user_id, project_id, zone_id, section_id, name, shell_type, pos_x, pos_y, sort_order
       ) values ($1, $2, $3, null, $4, $5, $6, $7, $8) returning id`,
      [input.userId, input.projectId, zoneId, shell.name, shell.shellType, shell.x, shell.y, shell.sortOrder],
    );
    shellIds.set(shell.id, id);
    for (let index = 0; index < Math.min(shell.attributes.length, 12); index += 1) {
      const attr = shell.attributes[index];
      if (!attr) continue;
      await q(
        `insert into estimate_builder_shell_attrs (shell_id, slot, attr_key, attr_value) values ($1, $2, $3, $4)`,
        [id, index + 1, attr.key, attr.value],
      );
    }
  }
  for (const item of plan.items) {
    const shellId = item.shellId == null ? null : live(item.shellId, shellIds);
    const id = await insertReturning(
      q,
      `insert into estimate_builder_items (
         user_id, project_id, shell_id, part_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, qty,
         belongs_to, power_zone, load_amps, load_type,
         receives_from_1, receives_from_2, receives_from_3, receives_from_4, receives_from_5,
         sends_to_1, sends_to_2, sends_to_3, sends_to_4, sends_to_5
       ) values (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
         $13, $14, $15, $16,
         $17, $18, $19, $20, $21,
         $22, $23, $24, $25, $26
       ) returning id`,
      [
        input.userId,
        input.projectId,
        shellId,
        item.partId,
        item.sourceKind,
        item.partNumber,
        item.name,
        item.x,
        item.y,
        item.unit || "ea",
        centCost(item.unitCost),
        item.qty,
        item.belongsTo,
        item.powerZone,
        item.loadAmps,
        item.loadType,
        item.receives[0] ?? "",
        item.receives[1] ?? "",
        item.receives[2] ?? "",
        item.receives[3] ?? "",
        item.receives[4] ?? "",
        item.sends[0] ?? "",
        item.sends[1] ?? "",
        item.sends[2] ?? "",
        item.sends[3] ?? "",
        item.sends[4] ?? "",
      ],
    );
    itemIds.set(item.id, id);
    for (let index = 0; index < item.capabilities.length && index < 5; index += 1) {
      const cap = item.capabilities[index];
      if (!cap) continue;
      await q(
        `insert into estimate_builder_capabilities (item_id, slot, attr_key, attr_value) values ($1, $2, $3, $4)`,
        [id, index + 1, cap.key, cap.value],
      );
    }
  }
  for (const muscle of plan.muscles) {
    const shellId = live(muscle.shellId, shellIds);
    if (shellId == null) continue;
    const id = await insertReturning(
      q,
      `insert into estimate_builder_muscles (user_id, project_id, shell_id, labor_key, label, pos_x, pos_y)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [input.userId, input.projectId, shellId, muscle.laborKey, muscle.label, muscle.x, muscle.y],
    );
    muscleIds.set(muscle.id, id);
    for (const entry of muscle.entries) {
      const itemId = live(entry.itemId, itemIds);
      if (itemId == null) continue;
      await q(
        `insert into estimate_builder_muscle_entries (muscle_id, item_id, source, hours, qty, label)
         values ($1, $2, $3, $4, $5, $6)`,
        [id, itemId, entry.source, entry.hours, entry.qty, entry.label],
      );
    }
  }
  for (const link of plan.links) {
    const fromId = live(link.fromId, itemIds);
    const toId = live(link.toId, itemIds);
    if (fromId == null || toId == null || fromId === toId) continue;
    await q(
      `insert into estimate_builder_links (user_id, project_id, from_item_id, to_item_id, from_slot, to_slot)
       values ($1, $2, $3, $4, $5, $6)`,
      [input.userId, input.projectId, fromId, toId, link.fromSlot, link.toSlot],
    );
  }
  for (const link of plan.flowLinks) {
    const map = link.kind === "shell" ? shellIds : systemIds;
    const fromId = live(link.fromId, map);
    const toId = live(link.toId, map);
    if (fromId == null || toId == null || fromId === toId) continue;
    await insertFlow(q, input, link.kind, fromId, toId);
  }
  for (const link of plan.muscleLinks) {
    const fromId = live(link.fromId, muscleIds);
    const toId = live(link.toId, muscleIds);
    if (fromId == null || toId == null || fromId === toId) continue;
    await q(
      `insert into estimate_builder_muscle_links (user_id, project_id, from_muscle_id, to_muscle_id, complement_pct)
       values ($1, $2, $3, $4, $5)`,
      [input.userId, input.projectId, fromId, toId, link.complementPct],
    );
  }
  const sortRows = await q<{ n: number }>(
    `select coalesce(max(sort_order), -1) + 1 as n from line_items where project_id = $1`,
    [input.projectId],
  );
  let sort = Number(sortRows[0]?.n) || 0;
  for (const line of plan.lines) {
    const itemId = line.builderItemId == null ? null : live(line.builderItemId, itemIds);
    await q(
      `insert into line_items (
         user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
         line_notes, purchased, purchased_at, purchased_by, builder_item_id,
         eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours
       ) values (
         $1, $2, $3, $4, $5, $6, $7, $8, $9,
         $10, false, null, null, $11,
         $12, $13, $14, $15, $16, $17, $18, $19
       )`,
      [
        input.userId,
        input.projectId,
        line.section,
        line.partNumber,
        line.description,
        line.qty,
        line.unit || "ea",
        centCost(line.unitCost),
        sort,
        line.notes,
        itemId,
        line.hours.eng,
        line.hours.engOt,
        line.hours.shop,
        line.hours.suDb,
        line.hours.suDbOt,
        line.hours.sb,
        line.hours.sbOt,
        line.hours.shopWire,
      ],
    );
    sort += 1;
  }
  const rootId =
    plan.rootKind === "area"
      ? areaIds.get(plan.rootId)
      : plan.rootKind === "system"
        ? systemIds.get(plan.rootId)
        : plan.rootKind === "zone"
          ? zoneIds.get(plan.rootId)
          : shellIds.get(plan.rootId);
  if (rootId == null) throw new BuilderRuleError("The copy did not save.");
  return { rootKind: plan.rootKind, rootId };
}

async function loadCopyBoard(q: Query, userId: string, projectId: number): Promise<CopyBoard> {
  const structure = await loadBuilderHierarchy(q, userId, projectId);
  const items = await q<{
    id: number;
    shell_id: number | null;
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
  }>(
    `select id, shell_id, part_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, qty,
            belongs_to, power_zone, load_amps, load_type,
            receives_from_1, receives_from_2, receives_from_3, receives_from_4, receives_from_5,
            sends_to_1, sends_to_2, sends_to_3, sends_to_4, sends_to_5
       from estimate_builder_items
      where user_id = $1 and project_id = $2
      order by id`,
    [userId, projectId],
  );
  const itemIds = items.map((row) => Number(row.id));
  const caps = itemIds.length
    ? await q<{ item_id: number; attr_key: string; attr_value: string }>(
        `select item_id, attr_key, attr_value from estimate_builder_capabilities
          where item_id = any($1::int[]) order by item_id, slot`,
        [itemIds],
      )
    : [];
  const capsOf = new Map<number, { key: string; value: string }[]>();
  for (const cap of caps) {
    const list = capsOf.get(Number(cap.item_id)) ?? [];
    list.push({ key: cap.attr_key ?? "", value: cap.attr_value ?? "" });
    capsOf.set(Number(cap.item_id), list);
  }
  const links = await q<{ from_item_id: number; to_item_id: number; from_slot: number; to_slot: number }>(
    `select from_item_id, to_item_id, from_slot, to_slot from estimate_builder_links
      where user_id = $1 and project_id = $2 order by id`,
    [userId, projectId],
  );
  const lines = await q<{
    builder_item_id: number | null;
    purchased: boolean;
    purchased_at: string | null;
    purchased_by: string | null;
    section: string;
    part_number: string;
    description: string;
    qty: number;
    unit: string;
    unit_cost: number;
    sort_order: number;
    line_notes: string | null;
    eng_hours: number;
    eng_ot_hours: number;
    shop_hours: number;
    su_db_hours: number;
    su_db_ot_hours: number;
    sb_hours: number;
    sb_ot_hours: number;
    shop_wire_hours: number;
  }>(
    `select builder_item_id, coalesce(purchased, false) as purchased, purchased_at, purchased_by,
            section, part_number, description, qty, unit, unit_cost, sort_order, line_notes,
            eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours
       from line_items
      where user_id = $1 and project_id = $2 and builder_item_id is not null
      order by sort_order, id`,
    [userId, projectId],
  );
  const lineRows: CopyLine[] = lines.map((row) => ({
    builderItemId: row.builder_item_id == null ? null : Number(row.builder_item_id),
    purchased: row.purchased === true,
    purchasedAt: row.purchased_at ?? null,
    purchasedBy: row.purchased_by ?? null,
    section: row.section ?? "",
    partNumber: row.part_number ?? "",
    description: row.description ?? "",
    qty: Number(row.qty) || 0,
    unit: row.unit || "ea",
    unitCost: Number(row.unit_cost) || 0,
    sortOrder: Number(row.sort_order) || 0,
    notes: row.line_notes ?? "",
    hours: {
      eng: Number(row.eng_hours) || 0,
      engOt: Number(row.eng_ot_hours) || 0,
      shop: Number(row.shop_hours) || 0,
      suDb: Number(row.su_db_hours) || 0,
      suDbOt: Number(row.su_db_ot_hours) || 0,
      sb: Number(row.sb_hours) || 0,
      sbOt: Number(row.sb_ot_hours) || 0,
      shopWire: Number(row.shop_wire_hours) || 0,
    },
  }));
  return {
    areas: structure.areas,
    systems: structure.systems,
    zones: structure.zones,
    shells: structure.shells,
    items: items.map((row) => ({
      id: Number(row.id),
      shellId: row.shell_id == null ? null : Number(row.shell_id),
      partId: row.part_id == null ? null : Number(row.part_id),
      sourceKind: row.source_kind === "assembly" ? "assembly" : "part",
      partNumber: row.part_number ?? "",
      name: row.name ?? "",
      x: Number(row.pos_x) || 0,
      y: Number(row.pos_y) || 0,
      unit: row.unit || "ea",
      unitCost: Number(row.unit_cost) || 0,
      qty: Number(row.qty) || 0,
      belongsTo: row.belongs_to ?? "",
      powerZone: row.power_zone ?? "",
      loadAmps: Number(row.load_amps) || 0,
      loadType: row.load_type === "DC" ? "DC" : "AC",
      receives: [row.receives_from_1, row.receives_from_2, row.receives_from_3, row.receives_from_4, row.receives_from_5].map((value) => value ?? ""),
      sends: [row.sends_to_1, row.sends_to_2, row.sends_to_3, row.sends_to_4, row.sends_to_5].map((value) => value ?? ""),
      capabilities: capsOf.get(Number(row.id)) ?? [],
    })),
    links: links.map((row) => ({
      fromId: Number(row.from_item_id),
      toId: Number(row.to_item_id),
      fromSlot: Number(row.from_slot),
      toSlot: Number(row.to_slot),
    })),
    muscles: structure.muscles,
    flowLinks: structure.flowLinks,
    muscleLinks: structure.muscleLinks,
    lines: lineRows,
  };
}
