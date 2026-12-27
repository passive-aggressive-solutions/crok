import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ESTIMATE_READ_ONLY_MESSAGE, resolveEstimateScope } from "./estimate-scope-core.ts";
import { writeLocalLabor } from "./estimate-builder-hierarchy.ts";
import {
  addBuilderLink,
  applyBuilderSave,
  loadBuilderBoard,
  loadEstimateLines,
  loadSaveSnapshot,
  placeFromPart,
  priceBuilderItems,
  removeBuilderItem,
  removeBuilderLink,
  updateBuilderAttrs,
  type BuilderQuery,
} from "./estimate-builder-db.ts";
import {
  DEFAULT_LOAD_AMPS,
  LOAD_LINES_DRAFT_MESSAGE,
  LOADED_COLUMN_STEP,
  LOADED_ORIGIN,
  LOADED_ROW_STEP,
  attributesFromSource,
  builderCanChange,
  clearLinkSlots,
  connectItems,
  layoutLoadedLines,
  loadedBlocksOverlap,
  planBuilderSave,
  saveWriteMatchesLine,
  zoneTotals,
  type BuilderAttributes,
  type SaveLine,
  type SaveSection,
} from "./estimate-builder-core.ts";

const root = join(import.meta.dirname, "..", "..");

function source(): BuilderAttributes {
  return {
    belongsTo: "Panel A",
    powerZone: "North",
    loadAmps: 12.5,
    loadType: "DC",
    qty: 4,
    receives: ["Feed"],
    sends: ["", "Used"],
    capabilities: [
      { key: "poles", value: "3" },
      { key: "extra", value: "" },
    ],
  };
}

describe("estimate builder rules", () => {
  it("copies defaults onto the drop and leaves the source alone", () => {
    const stored = source();
    const copy = attributesFromSource(stored);
    copy.belongsTo = "Other";
    copy.capabilities[0]!.value = "9";
    copy.receives[0] = "Changed";
    copy.loadAmps = 1;
    assert.equal(stored.belongsTo, "Panel A");
    assert.equal(stored.capabilities[0]!.value, "3");
    assert.equal(stored.receives[0], "Feed");
    assert.equal(stored.loadAmps, 12.5);
    assert.equal(copy.qty, 4);
    copy.qty = 9;
    assert.equal(stored.qty, 4);
    assert.equal(attributesFromSource({ ...source(), qty: 0 }).qty, 1);
    assert.equal(copy.loadType, "DC");
    assert.equal(copy.powerZone, "North");
    assert.deepEqual(copy.sends, ["", "Used", "", "", ""]);
    assert.equal(copy.capabilities.length, 2);
    const junk = attributesFromSource({ ...source(), loadAmps: Number.NaN, loadType: "AC" });
    assert.equal(junk.loadAmps, DEFAULT_LOAD_AMPS);
    const many = attributesFromSource({
      ...source(),
      capabilities: [1, 2, 3, 4, 5, 6].map((n) => ({ key: `k${n}`, value: String(n) })),
    });
    assert.equal(many.capabilities.length, 5);
    assert.equal(many.capabilities[4]!.key, "k5");
  });

  it("fills the next empty send and receive slot and stops at five", () => {
    const sends = ["A", "", "", "", ""];
    const receives = ["", "", "", "", ""];
    const first = connectItems({
      fromId: 1,
      toId: 2,
      fromLabel: "RL-1",
      toLabel: "RL-2",
      sends,
      receives,
      existing: [],
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.fromSlot, 2);
    assert.equal(first.toSlot, 1);
    assert.equal(first.sends[1], "RL-2");
    assert.equal(first.receives[0], "RL-1");
    assert.equal(sends[1], "");
    const fullSends = ["1", "2", "3", "4", "5"];
    const blocked = connectItems({
      fromId: 1,
      toId: 3,
      fromLabel: "RL-1",
      toLabel: "RL-3",
      sends: fullSends,
      receives: ["", "", "", "", ""],
      existing: [],
    });
    assert.deepEqual(blocked, { ok: false, error: "This item already sends to 5 places." });
    const blockedIn = connectItems({
      fromId: 1,
      toId: 3,
      fromLabel: "RL-1",
      toLabel: "RL-3",
      sends: ["", "", "", "", ""],
      receives: ["1", "2", "3", "4", "5"],
      existing: [],
    });
    assert.deepEqual(blockedIn, { ok: false, error: "That item already receives from 5 places." });
    const same = connectItems({
      fromId: 4,
      toId: 4,
      fromLabel: "RL-1",
      toLabel: "RL-1",
      sends: ["", "", "", "", ""],
      receives: ["", "", "", "", ""],
      existing: [],
    });
    assert.equal(same.ok, false);
    const cleared = clearLinkSlots(first.sends, first.receives, first.fromSlot, first.toSlot);
    assert.equal(cleared.sends[1], "");
    assert.equal(cleared.receives[0], "");
    assert.equal(cleared.sends[0], "A");
  });

  it("totals AC and DC amps per power zone", () => {
    assert.deepEqual(
      zoneTotals([
        { powerZone: "North", loadAmps: 10, loadType: "AC" },
        { powerZone: " north ", loadAmps: 2.5, loadType: "AC" },
        { powerZone: "North", loadAmps: 4, loadType: "DC" },
        { powerZone: "", loadAmps: 99, loadType: "DC" },
        { powerZone: "South", loadAmps: 1, loadType: "AC" },
      ]),
      [
        { zone: "North", ac: 12.5, dc: 4 },
        { zone: "No zone", ac: 0, dc: 99 },
        { zone: "South", ac: 1, dc: 0 },
      ],
    );
  });

  it("saves builder lines into belongs_to sections without touching other lines", () => {
    const sections: SaveSection[] = [{ id: 1, name: "Labor", sortOrder: 0 }];
    const hand: SaveLine = {
      id: 9,
      builderItemId: null,
      purchased: false,
      section: "Labor",
      partNumber: "",
      description: "Hours",
      qty: 2,
      unit: "hr",
      unitCost: 80,
    };
    const items = [
      { id: 1, partId: 4, belongsTo: "Panel A", partNumber: "RL-1", name: "Relay", unit: "ea", unitCost: 12 },
      { id: 2, partId: 5, belongsTo: "panel a", partNumber: "RL-2", name: "Relay B", unit: "ea", unitCost: 8 },
      { id: 3, partId: 6, belongsTo: "Gear", partNumber: "KT-1", name: "Kit", unit: "ea", unitCost: 40 },
    ];
    const first = planBuilderSave({ items, sections, lines: [hand] });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.deepEqual(first.createSections, ["Panel A", "Gear"]);
    assert.deepEqual(first.deleteLineIds, []);
    assert.deepEqual(
      first.writes.map((row) => row.sectionName),
      ["Panel A", "Panel A", "Gear"],
    );
    assert.deepEqual(
      first.writes.map((row) => row.lineId),
      [null, null, null],
    );
    assert.deepEqual(
      first.writes.map((row) => row.qty),
      [1, 1, 1],
    );
    const lines: SaveLine[] = [
      hand,
      { id: 11, builderItemId: 1, purchased: false, section: "Panel A", partNumber: "RL-1", description: "Relay", qty: 1, unit: "ea", unitCost: 12 },
      { id: 12, builderItemId: 2, purchased: false, section: "Panel A", partNumber: "RL-2", description: "Relay B", qty: 1, unit: "ea", unitCost: 8 },
      { id: 13, builderItemId: 3, purchased: false, section: "Gear", partNumber: "KT-1", description: "Kit", qty: 1, unit: "ea", unitCost: 40 },
    ];
    const again = planBuilderSave({
      items,
      sections: [
        ...sections,
        { id: 2, name: "Panel A", sortOrder: 1 },
        { id: 3, name: "Gear", sortOrder: 2 },
      ],
      lines,
    });
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.deepEqual(again.createSections, []);
    assert.deepEqual(
      again.writes.map((row) => row.lineId),
      [11, 12, 13],
    );
    assert.deepEqual(again.deleteLineIds, []);
    const moved = planBuilderSave({
      items: [{ ...items[0]!, belongsTo: "Gear" }, items[1]!],
      sections: [
        ...sections,
        { id: 2, name: "Panel A", sortOrder: 1 },
        { id: 3, name: "Gear", sortOrder: 2 },
      ],
      lines,
    });
    assert.equal(moved.ok, true);
    if (!moved.ok) return;
    assert.equal(moved.writes.find((row) => row.itemId === 1)?.sectionName, "Gear");
    assert.deepEqual(moved.deleteLineIds, [13]);
    assert.equal(moved.writes.some((row) => row.lineId === 9), false);
    const blank = planBuilderSave({
      items: [{ ...items[0]!, belongsTo: "  " }],
      sections,
      lines: [hand],
    });
    assert.deepEqual(blank, { ok: false, error: "Set belongs to on every placed item. That name becomes the section." });
    const keptLine: SaveLine = {
      id: 11,
      builderItemId: 1,
      purchased: false,
      section: "Panel A",
      partNumber: "RL-1",
      description: "Relay",
      qty: 4,
      unit: "ea",
      unitCost: 12,
    };
    const kept = planBuilderSave({
      items: [items[0]!],
      sections: [
        ...sections,
        { id: 2, name: "Panel A", sortOrder: 1 },
      ],
      lines: [keptLine],
    });
    assert.equal(kept.ok, true);
    if (!kept.ok) return;
    assert.equal(kept.writes[0]?.qty, 4);
    assert.equal(saveWriteMatchesLine(keptLine, kept.writes[0]!), true);
    assert.deepEqual(kept.deleteLineIds, []);
    const purchasedQty = planBuilderSave({
      items: [items[0]!],
      sections: [
        ...sections,
        { id: 2, name: "Panel A", sortOrder: 1 },
      ],
      lines: [{ ...keptLine, purchased: true }],
    });
    assert.equal(purchasedQty.ok, true);
    if (!purchasedQty.ok) return;
    assert.deepEqual(purchasedQty.writes, []);
    assert.deepEqual(purchasedQty.deleteLineIds, []);
    const purchasedEdit = planBuilderSave({
      items: [{ ...items[0]!, name: "Changed" }],
      sections: [
        ...sections,
        { id: 2, name: "Panel A", sortOrder: 1 },
      ],
      lines: [{ ...keptLine, purchased: true }],
    });
    assert.deepEqual(purchasedEdit, { ok: false, error: "A purchased line can't be changed from the builder." });
  });

  it("stacks loaded lines in section columns without overlaps", () => {
    const sections = [
      { id: 1, name: "Labor", sortOrder: 0 },
      { id: 2, name: "Gear", sortOrder: 2 },
      { id: 3, name: "Panel", sortOrder: 1 },
    ];
    const lines = [
      { id: 1, section: "Gear", sortOrder: 0 },
      { id: 2, section: "Labor", sortOrder: 2 },
      { id: 3, section: "Labor", sortOrder: 1 },
      { id: 4, section: "Panel", sortOrder: 3 },
    ];
    const placed = layoutLoadedLines(lines, sections);
    const at = (id: number) => placed.find((row) => row.id === id);
    assert.equal(at(3)?.x, LOADED_ORIGIN);
    assert.equal(at(2)?.x, LOADED_ORIGIN);
    assert.equal(at(4)?.x, LOADED_ORIGIN + LOADED_COLUMN_STEP);
    assert.equal(at(1)?.x, LOADED_ORIGIN + LOADED_COLUMN_STEP * 2);
    assert.equal(at(3)?.y, LOADED_ORIGIN);
    assert.equal(at(2)?.y, LOADED_ORIGIN + LOADED_ROW_STEP);
    assert.equal((at(2)?.y ?? 0) - (at(3)?.y ?? 0), LOADED_ROW_STEP);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        assert.equal(loadedBlocksOverlap(placed[i]!, placed[j]!), false);
      }
    }
    const shifted = layoutLoadedLines(lines, sections, [{ x: LOADED_ORIGIN, y: LOADED_ORIGIN }]);
    const labor = shifted.find((row) => row.id === 3);
    assert.equal(labor?.x, LOADED_ORIGIN);
    assert.equal(labor?.y, LOADED_ORIGIN + LOADED_ROW_STEP);
    assert.equal(loadedBlocksOverlap(labor!, { x: LOADED_ORIGIN, y: LOADED_ORIGIN }), false);
    assert.equal(shifted.find((row) => row.id === 2)?.y, LOADED_ORIGIN + LOADED_ROW_STEP * 2);
  });

  it("lets editors change the canvas and keeps a view-only person on read", () => {
    assert.throws(
      () => resolveEstimateScope({ userId: "person", shopId: "shop", level: "view", isOwner: false, isDeveloper: false }, "edit"),
      { message: ESTIMATE_READ_ONLY_MESSAGE },
    );
    const viewer = resolveEstimateScope(
      { userId: "person", shopId: "shop", level: "view", isOwner: false, isDeveloper: false },
      "view",
    );
    const editor = resolveEstimateScope(
      { userId: "person", shopId: "shop", level: "edit", isOwner: false, isDeveloper: false },
      "edit",
    );
    assert.equal(viewer.canEdit, false);
    assert.equal(editor.canEdit, true);
    assert.equal(builderCanChange(editor.canEdit, false), true);
    assert.equal(builderCanChange(viewer.canEdit, false), false);
    assert.equal(builderCanChange(true, true), false);
    const server = readFileSync(join(root, "src/lib/estimate-builder.ts"), "utf8");
    const load = server.slice(server.indexOf("export const loadEstimateBuilder"), server.indexOf("export const placeBuilderItem"));
    assert.match(load, /estimateViewMiddleware/);
    assert.doesNotMatch(load, /estimateEditMiddleware/);
    for (const name of [
      "placeBuilderItem",
      "moveBuilderItemAt",
      "updateBuilderItem",
      "removeBuilderItemFromCanvas",
      "linkBuilderItems",
      "unlinkBuilderItems",
      "saveBuilderToEstimate",
      "loadEstimateLinesIntoBuilder",
      "moveBuilderFrameAt",
      "updateBuilderShell",
      "updateBuilderZone",
      "updateBuilderSystem",
      "updateBuilderArea",
      "createBuilderFrame",
      "deleteBuilderFrame",
      "linkBuilderFlow",
      "unlinkBuilderFlow",
      "linkBuilderMuscles",
      "unlinkBuilderMuscleLink",
      "updateBuilderLocalLabor",
      "saveBuilderShellCopy",
    ]) {
      const start = server.indexOf(`export const ${name}`);
      const next = server.indexOf("export const ", start + 10);
      const body = server.slice(start, next === -1 ? undefined : next);
      assert.match(body, /estimateEditMiddleware/);
      assert.match(body, /estimateCanEdit/);
    }
    assert.match(server, /proposalRecordLocked/);
    const loadLines = server.slice(server.indexOf("export const loadEstimateLinesIntoBuilder"));
    assert.match(loadLines, /proposalIsEditable/);
    assert.match(loadLines, /LOAD_LINES_DRAFT_MESSAGE/);
    assert.match(loadLines, /inShopTransaction/);
    assert.ok(loadLines.indexOf("proposalIsEditable") < loadLines.indexOf("inShopTransaction"));
    assert.ok(loadLines.indexOf("inShopTransaction") < loadLines.indexOf("noteChange"));
    assert.doesNotMatch(server, /builderImport|importAmps|bulkImport|importChart/i);
    const ui = readFileSync(join(root, "src/components/estimate-builder.tsx"), "utf8");
    const pop = ui.slice(ui.indexOf("function LoadLinesButton"), ui.indexOf("function LibraryRow"));
    assert.match(pop, /Load estimate lines/);
    assert.match(pop, /one block for each existing line/);
    assert.match(pop, /Removing a block later removes its line on Save/);
    assert.match(pop, /popover="auto"/);
    assert.match(pop, /data-testid="builder-load-lines"/);
    assert.doesNotMatch(pop, /overflow-/);
    const api = readdirSync(join(root, "src/routes/api"), { recursive: true }).map(String);
    assert.equal(api.some((name) => name.toLowerCase().includes("builder")), false);
  });

  it("keeps Builder last, after Material Slicer, on the estimate", () => {
    const page = readFileSync(join(root, "src/routes/jobs.$ref.tsx"), "utf8");
    const tabs = readFileSync(join(root, "src/lib/estimate-desk-tabs.ts"), "utf8");
    assert.match(tabs, /material-slicer/);
    assert.ok(tabs.indexOf("material-slicer") < tabs.indexOf('id: "builder"'));
    assert.ok(page.indexOf('id="estimate-panel-material-slicer"') < page.indexOf('id="estimate-panel-builder"'));
    assert.match(page, /fill=\{tab === "builder"\}/);
    assert.match(page, /<EstimateBuilder /);
    const migration = readFileSync(join(root, "migrations/0228_estimate_builder.sql"), "utf8");
    assert.match(migration, /load_amps double precision not null default 99/);
    assert.match(migration, /add column if not exists belongs_to/);
    assert.match(migration, /create table if not exists part_builder_capabilities/);
    assert.match(migration, /create table if not exists estimate_builder_items/);
    assert.match(migration, /create table if not exists estimate_builder_links/);
    assert.match(migration, /builder_item_id/);
    assert.doesNotMatch(migration, /drop table/i);
  });
});

const STUB = `
create table parts (
  id serial primary key,
  user_id text not null,
  part_number text not null default '',
  description text not null,
  section text not null default 'Material',
  part_type text not null default '',
  unit text not null default 'ea',
  uom text not null default '',
  unit_cost double precision not null default 0,
  is_assembly boolean not null default false
);
create table projects (
  id serial primary key,
  user_id text not null,
  number text not null,
  name text not null,
  status text not null default 'estimate',
  bid_state text,
  estimate_number text
);
create table line_items (
  id serial primary key,
  user_id text not null,
  project_id int not null,
  section text not null default 'Labor',
  part_number text not null default '',
  description text not null default '',
  qty double precision not null default 1,
  unit text not null default 'ea',
  unit_cost double precision not null default 0,
  sort_order int not null default 0,
  estimate_section_id int,
  price_list text,
  eng_hours double precision not null default 0,
  eng_ot_hours double precision not null default 0,
  shop_hours double precision not null default 0,
  su_db_hours double precision not null default 0,
  su_db_ot_hours double precision not null default 0,
  sb_hours double precision not null default 0,
  sb_ot_hours double precision not null default 0,
  shop_wire_hours double precision not null default 0,
  misc_applies boolean not null default false,
  misc_base double precision,
  purchased boolean not null default false
);
create table estimate_sections (
  id serial primary key,
  user_id text not null,
  project_id int not null,
  name text not null,
  sort_order int not null default 0,
  is_default boolean not null default false
);
create unique index estimate_sections_project_name_idx
  on estimate_sections (project_id, lower(btrim(name)));
insert into projects (user_id, number, name) values ('shop', 'draft-copy', 'Panel build');
`;

async function openBuilderDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(`
    insert into parts (user_id, part_number, description, is_assembly, unit_cost) values
      ('shop', 'RL-1', 'Relay', false, 12),
      ('shop', 'KT-1', 'Kit', true, 40)
  `);
  const file = readFileSync(join(root, "migrations/0228_estimate_builder.sql"), "utf8");
  const qtyFile = readFileSync(join(root, "migrations/0229_estimate_builder_qty.sql"), "utf8");
  const shellFile = readFileSync(join(root, "migrations/0230_estimate_builder_shells.sql"), "utf8");
  const apply = () => db.exec(`begin;\n${file}\n${qtyFile}\n${shellFile}\ncommit;`);
  await apply();
  const q: BuilderQuery = async (text, params = []) => (await db.query(text, params)).rows as never[];
  return { db, q, apply };
}

describe("estimate builder rows", () => {
  it("seeds 99 amps on existing parts and assemblies and can run again", async () => {
    const { db, apply } = await openBuilderDb();
    try {
      const rows = await db.query<{ description: string; is_assembly: boolean; load_amps: number; load_type: string }>(
        `select description, is_assembly, load_amps, load_type from parts order by id`,
      );
      assert.equal(rows.rows.length, 2);
      assert.equal(Number(rows.rows[0]?.load_amps), 99);
      assert.equal(Number(rows.rows[1]?.load_amps), 99);
      assert.equal(rows.rows[0]?.is_assembly, false);
      assert.equal(rows.rows[1]?.is_assembly, true);
      assert.equal(rows.rows[0]?.load_type, "AC");
      await apply();
      const again = await db.query<{ n: number }>(`select count(*)::int as n from parts`);
      assert.equal(Number(again.rows[0]?.n), 2);
    } finally {
      await db.close();
    }
  });

  it("copies part defaults on drop, limits links to five, and clears them", async () => {
    const { db, q } = await openBuilderDb();
    try {
      await db.query(`update parts set belongs_to = 'Panel A', power_zone = 'North', load_amps = 12.5, load_type = 'DC', receives_from_1 = 'Feed' where part_number = 'RL-1'`);
      await db.query(
        `insert into part_builder_capabilities (part_id, slot, attr_key, attr_value)
         select id, 1, 'poles', '3' from parts where part_number = 'RL-1'`,
      );
      const relay = await db.query<{ id: number }>(`select id from parts where part_number = 'RL-1'`);
      const kit = await db.query<{ id: number }>(`select id from parts where part_number = 'KT-1'`);
      const project = await db.query<{ id: number }>(`select id from projects`);
      const projectId = Number(project.rows[0]?.id);
      await placeFromPart(q, { userId: "shop", catalogUserId: "shop", projectId, partId: Number(relay.rows[0]?.id), x: 40, y: 50 });
      await placeFromPart(q, { userId: "shop", catalogUserId: "shop", projectId, partId: Number(kit.rows[0]?.id), x: 200, y: 50 });
      const board = await loadBuilderBoard(q, "shop", projectId);
      const placedRelay = board.items.find((item) => item.partNumber === "RL-1");
      const placedKit = board.items.find((item) => item.partNumber === "KT-1");
      assert.ok(placedRelay && placedKit);
      assert.equal(placedRelay.belongsTo, "Panel A");
      assert.equal(placedRelay.powerZone, "North");
      assert.equal(placedRelay.loadAmps, 12.5);
      assert.equal(placedRelay.loadType, "DC");
      assert.equal(placedRelay.receives[0], "Feed");
      assert.deepEqual(placedRelay.capabilities, [{ key: "poles", value: "3" }]);
      assert.equal(placedRelay.x, 40);
      assert.equal(placedKit.sourceKind, "assembly");
      assert.equal(placedKit.loadAmps, 99);
      assert.equal(placedKit.loadType, "AC");
      assert.equal(placedKit.capabilities.length, 0);
      await updateBuilderAttrs(q, {
        userId: "shop",
        projectId,
        itemId: placedRelay.id,
        attrs: { ...placedRelay, belongsTo: "Gear", capabilities: [{ key: "poles", value: "4" }] },
      });
      const partAfter = await db.query<{ belongs_to: string; attr_value: string }>(
        `select p.belongs_to, c.attr_value
           from parts p
           join part_builder_capabilities c on c.part_id = p.id
          where p.part_number = 'RL-1'`,
      );
      assert.equal(partAfter.rows[0]?.belongs_to, "Panel A");
      assert.equal(partAfter.rows[0]?.attr_value, "3");
      for (let n = 0; n < 6; n += 1) {
        await db.query(`insert into parts (user_id, part_number, description) values ('shop', $1, $2)`, [`T-${n}`, `Target ${n}`]);
        const row = await db.query<{ id: number }>(`select id from parts where part_number = $1`, [`T-${n}`]);
        await placeFromPart(q, { userId: "shop", catalogUserId: "shop", projectId, partId: Number(row.rows[0]?.id), x: n * 10, y: 80 });
      }
      const withTargets = await loadBuilderBoard(q, "shop", projectId);
      const from = withTargets.items.find((item) => item.partNumber === "RL-1");
      assert.ok(from);
      const ends = withTargets.items.filter((item) => item.partNumber.startsWith("T-"));
      assert.equal(ends.length, 6);
      for (let n = 0; n < 5; n += 1) {
        const linked = await addBuilderLink(q, { userId: "shop", projectId, fromId: from.id, toId: ends[n]!.id });
        assert.equal(linked.ok, true);
      }
      const blocked = await addBuilderLink(q, { userId: "shop", projectId, fromId: from.id, toId: ends[5]!.id });
      assert.deepEqual(blocked, { ok: false, error: "This item already sends to 5 places." });
      const linkedBoard = await loadBuilderBoard(q, "shop", projectId);
      const sender = linkedBoard.items.find((item) => item.id === from.id);
      assert.equal(sender?.sends.filter((slot) => slot !== "").length, 5);
      const firstLink = linkedBoard.links[0];
      assert.ok(firstLink);
      const receiverBefore = linkedBoard.items.find((item) => item.id === firstLink.toId);
      assert.equal(receiverBefore?.receives[firstLink.toSlot - 1], "RL-1");
      await removeBuilderLink(q, { userId: "shop", projectId, linkId: firstLink.id });
      const cleared = await loadBuilderBoard(q, "shop", projectId);
      const senderAfter = cleared.items.find((item) => item.id === from.id);
      const receiverAfter = cleared.items.find((item) => item.id === firstLink.toId);
      assert.equal(senderAfter?.sends[firstLink.fromSlot - 1], "");
      assert.equal(receiverAfter?.receives[firstLink.toSlot - 1], "");
      assert.equal(cleared.links.some((link) => link.id === firstLink.id), false);
      const opened = await addBuilderLink(q, { userId: "shop", projectId, fromId: from.id, toId: ends[5]!.id });
      assert.equal(opened.ok, true);
      await removeBuilderItem(q, { userId: "shop", projectId, itemId: ends[5]!.id });
      const afterRemove = await loadBuilderBoard(q, "shop", projectId);
      const senderFinal = afterRemove.items.find((item) => item.id === from.id);
      assert.equal(senderFinal?.sends.filter((slot) => slot !== "").length, 4);
      assert.equal(afterRemove.items.some((item) => item.id === ends[5]!.id), false);
    } finally {
      await db.close();
    }
  });

  it("writes belongs_to sections once and leaves lines the builder did not create", async () => {
    const { db, q } = await openBuilderDb();
    try {
      await db.query(`update parts set belongs_to = 'Panel A', unit_cost = 12 where part_number = 'RL-1'`);
      await db.query(`update parts set belongs_to = 'Gear', unit_cost = 40 where part_number = 'KT-1'`);
      await db.query(`insert into parts (user_id, part_number, description, unit_cost) values ('shop', 'RL-2', 'Relay B', 8)`);
      await db.query(`update parts set belongs_to = 'Panel A' where part_number = 'RL-2'`);
      const project = await db.query<{ id: number }>(`select id from projects`);
      const projectId = Number(project.rows[0]?.id);
      await db.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values ('shop', $1, 'Labor', 0, true)`,
        [projectId],
      );
      await db.query(
        `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost) values ('shop', $1, 'Labor', 'Hours', 2, 'hr', 80)`,
        [projectId],
      );
      for (const number of ["RL-1", "RL-2", "KT-1"]) {
        const part = await db.query<{ id: number }>(`select id from parts where part_number = $1`, [number]);
        await placeFromPart(q, { userId: "shop", catalogUserId: "shop", projectId, partId: Number(part.rows[0]?.id), x: 10, y: 10 });
      }
      const snapshot = await loadSaveSnapshot(q, "shop", projectId);
      const first = await applyBuilderSave(q, { userId: "shop", projectId, ...snapshot });
      assert.deepEqual(first.createdSections, ["Panel A", "Gear"]);
      assert.equal(first.written, 3);
      assert.equal(first.deleted, 0);
      const lines = await db.query<{ id: number; section: string; part_number: string; builder_item_id: number | null; description: string }>(
        `select id, section, part_number, builder_item_id, description from line_items order by id`,
      );
      assert.equal(lines.rows.length, 4);
      assert.equal(lines.rows[0]?.description, "Hours");
      assert.equal(lines.rows[0]?.builder_item_id, null);
      assert.deepEqual(
        lines.rows.slice(1).map((row) => row.section),
        ["Panel A", "Panel A", "Gear"],
      );
      const secondSnap = await loadSaveSnapshot(q, "shop", projectId);
      const second = await applyBuilderSave(q, { userId: "shop", projectId, ...secondSnap });
      assert.deepEqual(second.createdSections, []);
      assert.equal(second.deleted, 0);
      const still = await db.query<{ id: number; builder_item_id: number | null }>(
        `select id, builder_item_id from line_items order by id`,
      );
      assert.deepEqual(
        still.rows.map((row) => Number(row.id)),
        lines.rows.map((row) => Number(row.id)),
      );
      const gear = (await loadBuilderBoard(q, "shop", projectId)).items.find((item) => item.partNumber === "KT-1");
      assert.ok(gear);
      await removeBuilderItem(q, { userId: "shop", projectId, itemId: gear.id });
      const thirdSnap = await loadSaveSnapshot(q, "shop", projectId);
      const third = await applyBuilderSave(q, { userId: "shop", projectId, ...thirdSnap });
      assert.equal(third.deleted, 1);
      const left = await db.query<{ description: string; part_number: string; builder_item_id: number | null }>(
        `select description, part_number, builder_item_id from line_items order by id`,
      );
      assert.equal(left.rows.length, 3);
      assert.equal(left.rows[0]?.description, "Hours");
      assert.equal(left.rows.some((row) => row.part_number === "KT-1"), false);
      const sections = await db.query<{ name: string }>(`select name from estimate_sections order by sort_order, id`);
      assert.deepEqual(
        sections.rows.map((row) => row.name),
        ["Labor", "Panel A", "Gear"],
      );
    } finally {
      await db.close();
    }
  });

  it("loads unowned lines once, skips purchased lines, and a following save changes nothing", async () => {
    const { db, q } = await openBuilderDb();
    try {
      await db.query(
        `update parts set belongs_to = 'Catalog bay', power_zone = 'North', load_amps = 12.5, load_type = 'DC', unit = 'ea', unit_cost = 12, description = 'Relay' where part_number = 'RL-1'`,
      );
      await db.query(
        `update parts set belongs_to = 'Catalog bay', power_zone = 'South', load_amps = 4, load_type = 'AC', unit_cost = 99, description = 'Kit' where part_number = 'KT-1'`,
      );
      await db.query(
        `insert into part_builder_capabilities (part_id, slot, attr_key, attr_value)
         select id, 1, 'poles', '3' from parts where part_number = 'RL-1' and user_id = 'shop'`,
      );
      await db.query(
        `insert into parts (user_id, part_number, description, load_amps) values ('other', 'RL-1', 'Other shop relay', 1)`,
      );
      const project = await db.query<{ id: number }>(`select id from projects where number = 'draft-copy'`);
      const projectId = Number(project.rows[0]?.id);
      await db.query(`update projects set bid_state = 'draft' where id = $1`, [projectId]);
      await db.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values
           ('shop', $1, 'Labor', 0, true),
           ('shop', $1, 'Gear', 1, false),
           ('shop', $1, 'Panel', 2, false)`,
        [projectId],
      );
      const sectionId = async (name: string) => {
        const row = await db.query<{ id: number }>(
          `select id from estimate_sections where project_id = $1 and name = $2`,
          [projectId, name],
        );
        return Number(row.rows[0]?.id);
      };
      const laborId = await sectionId("Labor");
      const gearId = await sectionId("Gear");
      const panelId = await sectionId("Panel");
      const parked = await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, qty, belongs_to, load_amps, load_type
         ) values ('shop', $1, 'part', 'EX-1', 'Already placed', $2, $3, 'ea', 5, 3, 'Panel', 99, 'AC')
         returning id`,
        [projectId, LOADED_ORIGIN + LOADED_COLUMN_STEP * 2, LOADED_ORIGIN],
      );
      const parkedId = Number(parked.rows[0]?.id);
      await db.query(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, misc_applies, misc_base, purchased, builder_item_id
         ) values
           ('shop', $1, 'Labor', 'RL-1', 'Relay on the estimate', 4, 'ft', 12.5, 0, $2, true, 1.5, false, null),
           ('shop', $1, 'Gear', 'UNKNOWN-9', 'Loose device', 2, 'ea', 3, 2, $3, false, null, false, null),
           ('shop', $1, 'Panel', 'kt-1', 'Kit on the estimate', 1, 'ea', 40, 3, $4, false, null, false, null),
           ('shop', $1, 'Labor', '', 'Hours', 6, 'hr', 80, 1, $2, false, null, false, null),
           ('shop', $1, 'Gear', 'BUY-1', 'Bought device', 8, 'ea', 9, 4, $3, false, null, true, null),
           ('shop', $1, 'Panel', 'EX-1', 'Already placed', 3, 'ea', 5, 5, $4, true, 2, false, $5)`,
        [projectId, laborId, gearId, panelId, parkedId],
      );
      const before = await db.query(
        `select id, section, part_number, description, qty, unit, unit_cost, sort_order, purchased, misc_applies, misc_base, builder_item_id
           from line_items where project_id = $1 order by sort_order, id`,
        [projectId],
      );
      const first = await loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId });
      assert.deepEqual(first, { loaded: 4, skippedPurchased: 1, alreadyInBuilder: 1, builtShells: true });
      const after = await db.query<{
        id: number;
        section: string;
        part_number: string;
        description: string;
        qty: number;
        unit: string;
        unit_cost: number;
        sort_order: number;
        purchased: boolean;
        misc_applies: boolean;
        misc_base: number | null;
        builder_item_id: number | null;
      }>(
        `select id, section, part_number, description, qty, unit, unit_cost, sort_order, purchased, misc_applies, misc_base, builder_item_id
           from line_items where project_id = $1 order by sort_order, id`,
        [projectId],
      );
      assert.equal(after.rows.length, before.rows.length);
      for (let i = 0; i < after.rows.length; i += 1) {
        const prev = before.rows[i] as (typeof after.rows)[number];
        const next = after.rows[i]!;
        assert.equal(next.section, prev.section);
        assert.equal(next.part_number, prev.part_number);
        assert.equal(next.description, prev.description);
        assert.equal(Number(next.qty), Number(prev.qty));
        assert.equal(next.unit, prev.unit);
        assert.equal(Number(next.unit_cost), Number(prev.unit_cost));
        assert.equal(next.purchased, prev.purchased);
        assert.equal(next.misc_applies, prev.misc_applies);
        assert.equal(next.misc_base, prev.misc_base);
      }
      const bought = after.rows.find((row) => row.part_number === "BUY-1");
      assert.equal(bought?.builder_item_id, null);
      assert.equal(bought?.purchased, true);
      const board = await loadBuilderBoard(q, "shop", projectId);
      const relay = board.items.find((item) => item.partNumber === "RL-1");
      const loose = board.items.find((item) => item.partNumber === "UNKNOWN-9");
      const kit = board.items.find((item) => item.partNumber === "kt-1");
      const hours = board.items.find((item) => item.name === "Hours");
      assert.ok(relay && loose && kit && hours);
      const shopRelay = await db.query<{ id: number }>(`select id from parts where user_id = 'shop' and part_number = 'RL-1'`);
      const shopKit = await db.query<{ id: number }>(`select id from parts where user_id = 'shop' and part_number = 'KT-1'`);
      assert.equal(relay.partId, Number(shopRelay.rows[0]?.id));
      assert.equal(relay.belongsTo, "Labor");
      assert.equal(relay.powerZone, "North");
      assert.equal(relay.loadAmps, 12.5);
      assert.equal(relay.loadType, "DC");
      assert.deepEqual(relay.capabilities, [{ key: "poles", value: "3" }]);
      assert.equal(relay.name, "Relay on the estimate");
      assert.equal(relay.unit, "ft");
      assert.equal(relay.unitCost, 12.5);
      assert.equal(hours.partId, null);
      assert.equal(hours.loadAmps, 99);
      assert.equal(hours.loadType, "AC");
      assert.equal(hours.powerZone, "");
      assert.ok(hours.x > relay.x);
      assert.ok(loose.y > relay.y);
      assert.equal(loose.partId, null);
      assert.equal(loose.loadAmps, 99);
      assert.equal(loose.loadType, "AC");
      assert.equal(loose.belongsTo, "Gear");
      assert.equal(kit.partId, Number(shopKit.rows[0]?.id));
      assert.equal(kit.sourceKind, "assembly");
      assert.equal(kit.belongsTo, "Panel");
      assert.equal(kit.powerZone, "South");
      assert.equal(kit.loadAmps, 4);
      assert.equal(kit.name, "Kit on the estimate");
      assert.equal(kit.unitCost, 40);
      assert.ok(kit.y > loose.y);
      assert.equal(board.areas[0]?.name, "Area 1");
      assert.equal(board.systems[0]?.name, "System 1");
      assert.deepEqual(board.zones.map((zone) => zone.name).sort(), ["North", "South", "Zone 1"]);
      assert.deepEqual(board.shells.map((shell) => shell.name).sort(), ["Gear", "Labor", "Panel"]);
      const hoursMuscle = board.muscles.find((muscle) => muscle.entries.some((entry) => entry.itemId === hours.id));
      assert.equal(hoursMuscle?.entries.find((entry) => entry.itemId === hours.id)?.source, "standalone");
      assert.equal(board.muscles.some((muscle) => muscle.entries.some((entry) => entry.itemId === relay.id && entry.source === "standalone")), false);
      assert.equal(board.flowLinks.length, 2);
      const blocks = [relay, loose, kit, hours];
      for (let i = 0; i < blocks.length; i += 1) {
        for (let j = i + 1; j < blocks.length; j += 1) {
          assert.equal(loadedBlocksOverlap(blocks[i]!, blocks[j]!), false);
        }
      }
      const catalog = await db.query<{ belongs_to: string }>(`select belongs_to from parts where user_id = 'shop' and part_number = 'RL-1'`);
      assert.equal(catalog.rows[0]?.belongs_to, "Catalog bay");
      const again = await loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId });
      assert.deepEqual(again, { loaded: 0, skippedPurchased: 1, alreadyInBuilder: 5, builtShells: false });
      const itemCount = await db.query<{ n: number }>(
        `select count(*)::int as n from estimate_builder_items where project_id = $1`,
        [projectId],
      );
      assert.equal(Number(itemCount.rows[0]?.n), 5);
      const stillBought = await db.query<{ builder_item_id: number | null }>(
        `select builder_item_id from line_items where project_id = $1 and part_number = 'BUY-1'`,
        [projectId],
      );
      assert.equal(stillBought.rows[0]?.builder_item_id, null);
      const snapshot = await loadSaveSnapshot(q, "shop", projectId);
      const plan = planBuilderSave(snapshot);
      assert.equal(plan.ok, true);
      if (!plan.ok) return;
      assert.deepEqual(plan.deleteLineIds, []);
      assert.deepEqual(plan.createSections, []);
      const changes = plan.writes.filter((write) => {
        const line = snapshot.lines.find((row) => row.id === write.lineId);
        return !line || !saveWriteMatchesLine(line, write);
      });
      assert.deepEqual(changes, []);
      const savedBefore = await db.query(
        `select id, section, part_number, description, qty, unit, unit_cost, purchased, misc_applies, misc_base, builder_item_id, estimate_section_id
           from line_items where project_id = $1 order by id`,
        [projectId],
      );
      const applied = await applyBuilderSave(q, { userId: "shop", projectId, ...snapshot });
      assert.equal(applied.deleted, 0);
      assert.deepEqual(applied.createdSections, []);
      const savedAfter = await db.query(
        `select id, section, part_number, description, qty, unit, unit_cost, purchased, misc_applies, misc_base, builder_item_id, estimate_section_id
           from line_items where project_id = $1 order by id`,
        [projectId],
      );
      assert.deepEqual(savedAfter.rows, savedBefore.rows);
    } finally {
      await db.close();
    }
  });

  it("builds shells around a flat canvas without copying its blocks or its links", async () => {
    const { db, q } = await openBuilderDb();
    try {
      const project = await db.query<{ id: number }>(`select id from projects where number = 'draft-copy'`);
      const projectId = Number(project.rows[0]?.id);
      await db.query(`update projects set bid_state = 'draft' where id = $1`, [projectId]);
      await db.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values
           ('shop', $1, 'Gear', 0, true),
           ('shop', $1, 'Labor', 1, false)`,
        [projectId],
      );
      const gear = await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, qty, belongs_to, load_amps, load_type,
           sends_to_1
         ) values ('shop', $1, 'part', 'PN-1', 'Relay block', 28, 28, 'ea', 12, 1, 'Gear', 99, 'AC', 'PN-2')
         returning id`,
        [projectId],
      );
      const sensor = await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, qty, belongs_to, load_amps, load_type,
           receives_from_1
         ) values ('shop', $1, 'part', 'PN-2', 'Sensor block', 28, 124, 'ea', 8, 1, 'Gear', 99, 'AC', 'PN-1')
         returning id`,
        [projectId],
      );
      const labor = await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, source_kind, part_number, name, pos_x, pos_y, unit, unit_cost, qty, belongs_to, load_amps, load_type
         ) values ('shop', $1, 'part', 'LB-1', 'Bench hours', 208, 28, 'hr', 40, 6, 'Labor', 99, 'AC')
         returning id`,
        [projectId],
      );
      const gearId = Number(gear.rows[0]?.id);
      const sensorId = Number(sensor.rows[0]?.id);
      const laborId = Number(labor.rows[0]?.id);
      await db.query(
        `insert into estimate_builder_links (user_id, project_id, from_item_id, to_item_id, from_slot, to_slot)
         values ('shop', $1, $2, $3, 1, 1)`,
        [projectId, gearId, sensorId],
      );
      const sectionId = async (name: string) => {
        const row = await db.query<{ id: number }>(
          `select id from estimate_sections where project_id = $1 and name = $2`,
          [projectId, name],
        );
        return Number(row.rows[0]?.id);
      };
      await db.query(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, builder_item_id
         ) values
           ('shop', $1, 'Gear', 'PN-1', 'Relay block', 1, 'ea', 12, 0, $2, $3),
           ('shop', $1, 'Gear', 'PN-2', 'Sensor block', 1, 'ea', 8, 1, $2, $4),
           ('shop', $1, 'Labor', 'LB-1', 'Bench hours', 6, 'hr', 40, 2, $5, $6)`,
        [projectId, await sectionId("Gear"), gearId, sensorId, await sectionId("Labor"), laborId],
      );
      const beforeIds = await db.query<{ id: number }>(
        `select id from estimate_builder_items where project_id = $1 order by id`,
        [projectId],
      );
      const first = await loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId });
      assert.deepEqual(first, { loaded: 0, skippedPurchased: 0, alreadyInBuilder: 3, builtShells: true });
      const board = await loadBuilderBoard(q, "shop", projectId);
      assert.deepEqual(
        board.items.map((item) => item.id),
        beforeIds.rows.map((row) => Number(row.id)),
      );
      assert.equal(board.areas[0]?.name, "Area 1");
      assert.equal(board.systems[0]?.name, "System 1");
      assert.ok(board.zones.length >= 1);
      assert.deepEqual(board.shells.map((shell) => shell.name).sort(), ["Gear", "Labor"]);
      assert.ok(board.items.every((item) => item.shellId != null));
      const hours = board.muscles.find((muscle) => muscle.entries.some((entry) => entry.itemId === laborId));
      assert.equal(hours?.entries.find((entry) => entry.itemId === laborId)?.source, "standalone");
      const links = await db.query<{ from_item_id: number; to_item_id: number }>(
        `select from_item_id, to_item_id from estimate_builder_links where project_id = $1 order by id`,
        [projectId],
      );
      assert.deepEqual(
        links.rows.map((row) => [Number(row.from_item_id), Number(row.to_item_id)]),
        [[gearId, sensorId]],
      );
      const shellCount = board.shells.length;
      const muscleCount = board.muscles.length;
      const again = await loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId });
      assert.equal(again.builtShells, false);
      assert.equal(again.loaded, 0);
      const second = await loadBuilderBoard(q, "shop", projectId);
      assert.equal(second.items.length, 3);
      assert.equal(second.shells.length, shellCount);
      assert.equal(second.muscles.length, muscleCount);
      const linksAgain = await db.query<{ n: number }>(
        `select count(*)::int as n from estimate_builder_links where project_id = $1`,
        [projectId],
      );
      assert.equal(Number(linksAgain.rows[0]?.n), 1);
    } finally {
      await db.close();
    }
  });

  it("keeps a muscle hour edit on the estimate line and off the catalog", async () => {
    const { db, q } = await openBuilderDb();
    try {
      await db.exec(`alter table parts add column if not exists labor_hours double precision not null default 0`);
      await db.query(`update parts set labor_hours = 9, description = 'Relay' where part_number = 'RL-1'`);
      const project = await db.query<{ id: number }>(`select id from projects where number = 'draft-copy'`);
      const projectId = Number(project.rows[0]?.id);
      await db.query(`update projects set bid_state = 'draft' where id = $1`, [projectId]);
      await db.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values ('shop', $1, 'Gear', 0, true)`,
        [projectId],
      );
      const section = await db.query<{ id: number }>(`select id from estimate_sections where project_id = $1`, [projectId]);
      await db.query(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, eng_hours, shop_hours
         ) values ('shop', $1, 'Gear', 'RL-1', 'Relay', 2, 'ea', 12, 0, $2, 1.5, 0)`,
        [projectId, section.rows[0]?.id],
      );
      await loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId });
      const board = await loadBuilderBoard(q, "shop", projectId);
      const relay = board.items.find((item) => item.partNumber === "RL-1");
      assert.ok(relay);
      const before = await db.query<{ labor_hours: number; description: string }>(
        `select labor_hours, description from parts where user_id = 'shop' and part_number = 'RL-1'`,
      );
      await writeLocalLabor(q, {
        userId: "shop",
        projectId,
        itemId: relay.id,
        laborKey: "eng",
        source: "bucket",
        hours: 4,
      });
      const line = await db.query<{ eng_hours: number }>(
        `select eng_hours from line_items where project_id = $1 and part_number = 'RL-1'`,
        [projectId],
      );
      const after = await db.query<{ labor_hours: number; description: string }>(
        `select labor_hours, description from parts where user_id = 'shop' and part_number = 'RL-1'`,
      );
      assert.equal(Number(line.rows[0]?.eng_hours), 4);
      assert.equal(Number(after.rows[0]?.labor_hours), Number(before.rows[0]?.labor_hours));
      assert.equal(after.rows[0]?.description, before.rows[0]?.description);
    } finally {
      await db.close();
    }
  });

  it("refuses to load lines unless the estimate is a draft", async () => {
    const { db, q } = await openBuilderDb();
    try {
      const made = await db.query<{ id: number; number: string }>(
        `insert into projects (user_id, number, name, status, bid_state) values
           ('shop', 'won-copy', 'Won copy', 'won', 'accepted'),
           ('shop', 'held-copy', 'Held copy', 'estimate', 'published'),
           ('shop', 'accepted-copy', 'Accepted copy', 'estimate', 'accepted'),
           ('shop', 'job-copy', 'Open job', 'active', 'draft')
         returning id, number`,
      );
      for (const project of made.rows) {
        await db.query(
          `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost) values ('shop', $1, 'Labor', 'Hours', 2, 'hr', 80)`,
          [project.id],
        );
        await assert.rejects(
          () => loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId: Number(project.id) }),
          { message: LOAD_LINES_DRAFT_MESSAGE },
        );
      }
      const left = await db.query<{ n: number }>(`select count(*)::int as n from estimate_builder_items`);
      assert.equal(Number(left.rows[0]?.n), 0);
      const lines = await db.query<{ builder_item_id: number | null }>(`select builder_item_id from line_items`);
      assert.ok(lines.rows.every((row) => row.builder_item_id == null));
    } finally {
      await db.close();
    }
  });

  it("prices a builder save like Add line, then a second save changes nothing", async () => {
    const { db, q } = await openBuilderDb();
    try {
      await db.exec(`
        alter table parts add column if not exists labor_hours double precision not null default 0;
        alter table parts add column if not exists list_price double precision;
        alter table parts add column if not exists misc_applies boolean not null default true;
        create table if not exists hour_types (
          id serial primary key,
          company_id text not null,
          code text not null,
          source_column text not null default ''
        );
        create table if not exists part_hours (
          id serial primary key,
          part_id int not null,
          hour_type_id int not null,
          company_id text not null,
          hours double precision
        );
        create table if not exists assembly_members (
          id serial primary key,
          user_id text not null,
          assembly_id int not null,
          component_id int not null,
          qty double precision not null default 1,
          customer_supplied boolean not null default false
        );
      `);
      await db.query(
        `update parts set labor_hours = 2, unit_cost = 12, list_price = 12, description = 'Relay', belongs_to = 'Material' where part_number = 'RL-1'`,
      );
      await db.query(
        `update parts set labor_hours = 1.5, unit_cost = 40, list_price = 40, description = 'Kit', belongs_to = 'Material' where part_number = 'KT-1'`,
      );
      const relay = await db.query<{ id: number }>(`select id from parts where part_number = 'RL-1'`);
      const kit = await db.query<{ id: number }>(`select id from parts where part_number = 'KT-1'`);
      const child = await db.query<{ id: number }>(
        `insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours) values ('shop', 'CH-1', 'Contact', 5, 5, 0.25) returning id`,
      );
      await db.query(
        `insert into assembly_members (user_id, assembly_id, component_id, qty) values ('shop', $1, $2, 2)`,
        [kit.rows[0]?.id, child.rows[0]?.id],
      );
      const project = await db.query<{ id: number }>(`select id from projects where number = 'draft-copy'`);
      const projectId = Number(project.rows[0]?.id);
      await db.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values ('shop', $1, 'Material', 0, true)`,
        [projectId],
      );
      const { resolveAddedCatalogLine } = await import("./estimate-line-price.ts");
      const editorRelay = await resolveAddedCatalogLine(q, {
        shopId: "shop",
        section: "Material",
        partNumber: "RL-1",
        description: "Relay",
        unitCost: 12,
        priceFrom: "sent",
      });
      const editorKit = await resolveAddedCatalogLine(q, {
        shopId: "shop",
        section: "Material",
        partNumber: "KT-1",
        description: "Kit",
        unitCost: 40,
        priceFrom: "sent",
      });
      assert.equal(editorRelay.hours.shopHours, 2);
      assert.equal(editorRelay.unitCost, 12);
      assert.equal(editorKit.unitCost, 40);
      assert.equal(editorKit.hours.shopHours, 1.5);
      await placeFromPart(q, { userId: "shop", catalogUserId: "shop", projectId, partId: Number(relay.rows[0]?.id), x: 28, y: 28 });
      await placeFromPart(q, { userId: "shop", catalogUserId: "shop", projectId, partId: Number(kit.rows[0]?.id), x: 208, y: 28 });
      const board = await loadBuilderBoard(q, "shop", projectId);
      assert.equal(board.items.length, 2);
      for (const item of board.items) {
        await updateBuilderAttrs(q, {
          userId: "shop",
          projectId,
          itemId: item.id,
          attrs: { ...item, qty: item.partNumber === "RL-1" ? 3 : 2 },
        });
      }
      const snapshot = await loadSaveSnapshot(q, "shop", projectId);
      const priced = await priceBuilderItems(q, { shopId: "shop", items: snapshot.items, lines: snapshot.lines });
      const first = await applyBuilderSave(q, { userId: "shop", projectId, ...snapshot, items: priced });
      assert.equal(first.written, 2);
      assert.equal(first.deleted, 0);
      const saved = await db.query<{
        section: string;
        part_number: string;
        description: string;
        qty: number;
        unit_cost: number;
        shop_hours: number;
        eng_hours: number;
        builder_item_id: number | null;
      }>(
        `select section, part_number, description, qty, unit_cost, shop_hours, eng_hours, builder_item_id
           from line_items where project_id = $1 order by part_number`,
        [projectId],
      );
      assert.equal(saved.rows.length, 2);
      const savedRelay = saved.rows.find((row) => row.part_number === "RL-1");
      const savedKit = saved.rows.find((row) => row.part_number === "KT-1");
      assert.ok(savedRelay && savedKit);
      assert.equal(savedRelay.section, "Material");
      assert.equal(Number(savedRelay.qty), 3);
      assert.equal(Number(savedRelay.unit_cost), editorRelay.unitCost);
      assert.equal(Number(savedRelay.shop_hours), editorRelay.hours.shopHours);
      assert.equal(savedKit.section, "Material");
      assert.equal(Number(savedKit.qty), 2);
      assert.equal(Number(savedKit.unit_cost), editorKit.unitCost);
      assert.equal(Number(savedKit.shop_hours), editorKit.hours.shopHours);
      assert.equal(savedKit.description, editorKit.description);
      const againSnap = await loadSaveSnapshot(q, "shop", projectId);
      const againPriced = await priceBuilderItems(q, { shopId: "shop", items: againSnap.items, lines: againSnap.lines });
      const plan = planBuilderSave({ ...againSnap, items: againPriced });
      assert.equal(plan.ok, true);
      if (!plan.ok) return;
      assert.deepEqual(plan.deleteLineIds, []);
      const changes = plan.writes.filter((write) => {
        const line = againSnap.lines.find((row) => row.id === write.lineId);
        return !line || !saveWriteMatchesLine(line, write);
      });
      assert.deepEqual(changes, []);
      const before = await db.query(`select * from line_items where project_id = $1 order by id`, [projectId]);
      await applyBuilderSave(q, { userId: "shop", projectId, ...againSnap, items: againPriced });
      const after = await db.query(`select * from line_items where project_id = $1 order by id`, [projectId]);
      assert.deepEqual(after.rows, before.rows);
    } finally {
      await db.close();
    }
  });
});
