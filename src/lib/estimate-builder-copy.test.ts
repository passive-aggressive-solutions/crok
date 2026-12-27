import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  besideRoot,
  builderKeyAction,
  canPaste,
  contentCounts,
  copyDragModifier,
  copyName,
  deleteNeedsStep,
  deleteSummary,
  extendedCents,
  menuEntries,
  placeMenu,
  planDeepCopy,
  sumCents,
  type CopyBoard,
} from "./estimate-builder-copy.ts";

const root = join(import.meta.dirname, "..", "..");

function hours() {
  return { eng: 1, engOt: 0, shop: 2, suDb: 0, suDbOt: 0, sb: 0, sbOt: 0, shopWire: 0 };
}

function board(): CopyBoard {
  return {
    areas: [{ id: 1, name: "Bay", x: 24, y: 24, sortOrder: 0, width: null, height: null }],
    systems: [{ id: 1, areaId: 1, name: "Line", x: 40, y: 60, sortOrder: 0, width: 480, height: 320 }],
    zones: [
      { id: 1, systemId: 1, name: "End", x: 60, y: 100, sortOrder: 0, width: null, height: null },
      { id: 2, systemId: 1, name: "Other", x: 360, y: 100, sortOrder: 1, width: null, height: null },
    ],
    shells: [
      { id: 1, zoneId: 1, sectionId: 7, name: "Gear", shellType: "conveyor", x: 80, y: 140, sortOrder: 0, attributes: [{ key: "speed", value: "60" }] },
      { id: 2, zoneId: 2, sectionId: 8, name: "Spare", shellType: "general", x: 380, y: 140, sortOrder: 0, attributes: [] },
    ],
    items: [
      {
        id: 11,
        shellId: 1,
        partId: 3,
        sourceKind: "part",
        partNumber: "GM-1",
        name: "Gear motor",
        x: 80,
        y: 140,
        unit: "ea",
        unitCost: 10.005,
        qty: 2,
        belongsTo: "Gear",
        powerZone: "End",
        loadAmps: 4.2,
        loadType: "AC",
        receives: ["", "", "", "", ""],
        sends: ["Panel", "", "", "", ""],
        capabilities: [{ key: "poles", value: "3" }],
      },
      {
        id: 12,
        shellId: 1,
        partId: null,
        sourceKind: "part",
        partNumber: "WL-1",
        name: "Wire",
        x: 90,
        y: 150,
        unit: "ft",
        unitCost: 1.2,
        qty: 3,
        belongsTo: "Gear",
        powerZone: "",
        loadAmps: 0,
        loadType: "AC",
        receives: ["", "", "", "", ""],
        sends: ["", "", "", "", ""],
        capabilities: [],
      },
      {
        id: 19,
        shellId: 2,
        partId: null,
        sourceKind: "part",
        partNumber: "OUT",
        name: "Outside",
        x: 400,
        y: 140,
        unit: "ea",
        unitCost: 5,
        qty: 1,
        belongsTo: "Spare",
        powerZone: "",
        loadAmps: 0,
        loadType: "DC",
        receives: ["", "", "", "", ""],
        sends: ["", "", "", "", ""],
        capabilities: [],
      },
    ],
    links: [
      { fromId: 11, toId: 12, fromSlot: 1, toSlot: 1 },
      { fromId: 11, toId: 19, fromSlot: 2, toSlot: 1 },
    ],
    muscles: [
      {
        id: 4,
        shellId: 1,
        laborKey: "shop",
        label: "SH",
        x: 0,
        y: 0,
        entries: [{ itemId: 11, source: "bucket", hours: 4, qty: 2, label: "GM-1" }],
      },
    ],
    flowLinks: [{ kind: "shell", fromId: 1, toId: 2 }],
    muscleLinks: [],
    lines: [
      {
        builderItemId: 11,
        purchased: true,
        purchasedAt: "2026-01-02T00:00:00.000Z",
        purchasedBy: "buyer-1",
        section: "Gear",
        partNumber: "GM-1",
        description: "Gear motor",
        qty: 2,
        unit: "ea",
        unitCost: 10.005,
        sortOrder: 1,
        notes: "keep",
        hours: hours(),
      },
    ],
  };
}

describe("builder deep copy", () => {
  it("gives new ids, keeps the cent total, drops edges that leave the subtree, and clears purchased", () => {
    const source = board();
    const shift = besideRoot({ x: 24, y: 24, w: 700, h: 400 }, []);
    const planned = planDeepCopy(source, { kind: "area", id: 1, dx: shift.dx, dy: shift.dy });
    assert.equal(planned.ok, true);
    if (!planned.ok) return;
    const plan = planned.plan;
    const ids = [
      ...plan.areas.map((row) => row.id),
      ...plan.systems.map((row) => row.id),
      ...plan.zones.map((row) => row.id),
      ...plan.shells.map((row) => row.id),
      ...plan.items.map((row) => row.id),
    ];
    assert.ok(ids.every((id) => id < 0));
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(plan.areas[0]?.name, "Bay (copy)");
    assert.equal(plan.shells.every((row) => row.sectionId == null), true);
    assert.equal(plan.links.length, 2);
    assert.equal(plan.droppedEdges, 0);
    assert.equal(plan.flowLinks.filter((link) => link.kind === "shell").length, 1);
    assert.equal(plan.lines.length, 3);
    for (const line of plan.lines) {
      assert.equal(line.purchased, false);
      assert.equal(line.purchasedAt, null);
      assert.equal(line.purchasedBy, null);
    }
    const bought = plan.lines.find((line) => line.partNumber === "GM-1");
    assert.equal(bought?.notes, "keep");
    assert.equal(bought?.hours.shop, 2);
    assert.equal(plan.totalCents, plan.sourceCents);
    assert.equal(plan.sourceCents, extendedCents(2, 10.005) + extendedCents(3, 1.2) + extendedCents(1, 5));
    assert.equal(sumCents(plan.items), sumCents(plan.items.map((item) => ({ qty: item.qty, unitCost: item.unitCost }))));
    const again = planDeepCopy(source, { kind: "shell", id: 1, dx: 40, dy: 0, target: { kind: "zone", id: 2 } });
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.plan.shells[0]?.zoneId, 2);
    assert.equal(again.plan.items.length, 2);
    assert.equal(again.plan.links.length, 1);
    assert.equal(again.plan.droppedEdges, 2);
  });

  it("names the next copy with a number and places it beside the original", () => {
    assert.equal(copyName("Bay", ["Bay"]), "Bay (copy)");
    assert.equal(copyName("Bay", ["Bay", "Bay (copy)"]), "Bay (copy 2)");
    assert.equal(copyName("Bay (copy)", ["Bay (copy)"]), "Bay (copy 2)");
    const spot = besideRoot({ x: 0, y: 0, w: 100, h: 40 }, [{ x: 124, y: 0, w: 100, h: 40 }]);
    assert.ok(spot.dx >= 224);
    const box = { x: 0 + spot.dx, y: 0, w: 100, h: 40 };
    assert.equal(box.x < 124 + 100 && box.x + box.w > 124 && box.y < 40 && box.y + box.h > 0, false);
  });

  it("builds the menu, flips it near the edge, and keeps a won estimate on Copy", () => {
    assert.deepEqual(
      menuEntries({ editable: false, target: "shell", pinned: true, clip: "shell" }).map((row) => row.id),
      ["copy"],
    );
    assert.deepEqual(
      menuEntries({ editable: false, target: "canvas", pinned: false, clip: "area" }).map((row) => row.id),
      [],
    );
    const edit = menuEntries({ editable: true, target: "zone", pinned: false, clip: null });
    assert.deepEqual(edit.map((row) => row.id), ["copy", "paste", "duplicate", "rename", "pin", "autofit", "delete"]);
    assert.equal(edit.find((row) => row.id === "paste")?.disabled, true);
    assert.equal(menuEntries({ editable: true, target: "zone", pinned: true, clip: "zone" }).find((row) => row.id === "pin")?.label, "Unpin");
    assert.equal(menuEntries({ editable: true, target: "zone", pinned: true, clip: null }).find((row) => row.id === "autofit")?.disabled, true);
    assert.equal(canPaste("area", "canvas"), true);
    assert.equal(canPaste("shell", "zone"), true);
    assert.equal(canPaste("shell", "canvas"), false);
    const flipped = placeMenu({ x: 900, y: 700, menuWidth: 180, menuHeight: 220, viewportWidth: 1000, viewportHeight: 800 });
    assert.ok(flipped.x + 180 <= 1000);
    assert.ok(flipped.y + 220 <= 800);
    assert.ok(flipped.x < 900);
    assert.equal(copyDragModifier({ ctrlKey: true, altKey: false }), true);
    assert.equal(copyDragModifier({ ctrlKey: false, altKey: true }), true);
    assert.equal(copyDragModifier({ ctrlKey: false, altKey: false }), false);
    assert.equal(builderKeyAction({ key: "c", ctrlKey: true, metaKey: false, altKey: false }), "copy");
    assert.equal(builderKeyAction({ key: "v", ctrlKey: false, metaKey: true, altKey: false }), "paste");
    assert.equal(builderKeyAction({ key: "d", ctrlKey: true, metaKey: false, altKey: true }), null);
    const counts = contentCounts(board(), "area", 1);
    assert.equal(counts.systems, 1);
    assert.equal(counts.zones, 2);
    assert.equal(counts.shells, 2);
    assert.equal(counts.lines, 3);
    assert.equal(deleteNeedsStep("area", counts), true);
    assert.equal(deleteNeedsStep("zone", counts), false);
    assert.match(deleteSummary("area", "Bay", counts), /2 zones/);
    assert.match(deleteSummary("area", "Bay", counts), /Purchased lines stay/);
  });

  it("copies in one transaction, resets purchased, and rolls back together", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { applyBuilderCopy } = await import("./estimate-builder-hierarchy.ts");
    const db = new PGlite();
    const apply = [
      readFileSync(join(root, "migrations/0228_estimate_builder.sql"), "utf8"),
      readFileSync(join(root, "migrations/0229_estimate_builder_qty.sql"), "utf8"),
      readFileSync(join(root, "migrations/0230_estimate_builder_shells.sql"), "utf8"),
      readFileSync(join(root, "migrations/0235_estimate_builder_frame_size.sql"), "utf8"),
    ].join("\n");
    await db.exec(`
      create table parts (
        id serial primary key,
        user_id text not null default '',
        part_number text not null default '',
        description text not null default '',
        is_assembly boolean not null default false
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        name text not null
      );
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        section text not null default '',
        part_number text not null default '',
        description text not null default '',
        qty double precision not null default 1,
        unit text not null default 'ea',
        unit_cost double precision not null default 0,
        sort_order int not null default 0,
        line_notes text not null default '',
        purchased boolean not null default false,
        purchased_at timestamptz,
        purchased_by text,
        builder_item_id int,
        eng_hours double precision not null default 0,
        eng_ot_hours double precision not null default 0,
        shop_hours double precision not null default 0,
        su_db_hours double precision not null default 0,
        su_db_ot_hours double precision not null default 0,
        sb_hours double precision not null default 0,
        sb_ot_hours double precision not null default 0,
        shop_wire_hours double precision not null default 0
      );
      create table audit_log (
        id serial primary key,
        note text not null
      );
      insert into projects (user_id, number, name) values ('shop', 'D-1', 'Sample');
      insert into audit_log (note) values ('leave this row');
    `);
    await db.exec(`begin;\n${apply}\ncommit;`);
    const projectId = Number((await db.query<{ id: number }>(`select id from projects`)).rows[0]?.id);
    const areaId = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_areas (user_id, project_id, name, pos_x, pos_y) values ('shop', $1, 'Bay', 24, 24) returning id`,
        [projectId],
      )).rows[0]?.id,
    );
    const systemId = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_systems (user_id, project_id, area_id, name, pos_x, pos_y)
         values ('shop', $1, $2, 'Line', 40, 60) returning id`,
        [projectId, areaId],
      )).rows[0]?.id,
    );
    const zoneId = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_zones (user_id, project_id, system_id, name, pos_x, pos_y)
         values ('shop', $1, $2, 'End', 56, 90) returning id`,
        [projectId, systemId],
      )).rows[0]?.id,
    );
    const otherZone = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_zones (user_id, project_id, system_id, name, pos_x, pos_y)
         values ('shop', $1, $2, 'Other', 400, 90) returning id`,
        [projectId, systemId],
      )).rows[0]?.id,
    );
    const shellId = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_shells (user_id, project_id, zone_id, section_id, name, shell_type, pos_x, pos_y)
         values ('shop', $1, $2, null, 'Gear', 'conveyor', 80, 120) returning id`,
        [projectId, zoneId],
      )).rows[0]?.id,
    );
    const outsideShell = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_shells (user_id, project_id, zone_id, name, shell_type, pos_x, pos_y)
         values ('shop', $1, $2, 'Spare', 'general', 420, 120) returning id`,
        [projectId, otherZone],
      )).rows[0]?.id,
    );
    const itemId = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, shell_id, source_kind, part_number, name, unit, unit_cost, qty, pos_x, pos_y
         ) values ('shop', $1, $2, 'part', 'GM-1', 'Gear motor', 'ea', 10.005, 2, 80, 120) returning id`,
        [projectId, shellId],
      )).rows[0]?.id,
    );
    const wireId = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, shell_id, source_kind, part_number, name, unit, unit_cost, qty
         ) values ('shop', $1, $2, 'part', 'WL-1', 'Wire', 'ft', 1.25, 4) returning id`,
        [projectId, shellId],
      )).rows[0]?.id,
    );
    const outsideId = Number(
      (await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, shell_id, source_kind, part_number, name, unit, unit_cost, qty
         ) values ('shop', $1, $2, 'part', 'OUT', 'Outside', 'ea', 5, 1) returning id`,
        [projectId, outsideShell],
      )).rows[0]?.id,
    );
    await db.query(
      `insert into estimate_builder_links (user_id, project_id, from_item_id, to_item_id, from_slot, to_slot)
       values ('shop', $1, $2, $3, 1, 1), ('shop', $1, $2, $4, 2, 1)`,
      [projectId, itemId, wireId, outsideId],
    );
    await db.query(
      `insert into estimate_builder_flow_links (user_id, project_id, kind, from_shell_id, to_shell_id)
       values ('shop', $1, 'shell', $2, $3)`,
      [projectId, shellId, outsideShell],
    );
    await db.query(
      `insert into line_items (
         user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
         line_notes, purchased, purchased_at, purchased_by, builder_item_id, shop_hours
       ) values ('shop', $1, 'Gear', 'GM-1', 'Gear motor', 2, 'ea', 10.005, 0, 'keep', true, now(), 'buyer-1', $2, 2)`,
      [projectId, itemId],
    );
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    const created = await applyBuilderCopy(q, {
      userId: "shop",
      projectId,
      kind: "zone",
      id: zoneId,
      dx: 280,
      dy: 0,
      target: { kind: "system", id: systemId },
    });
    assert.equal(created.rootKind, "zone");
    assert.notEqual(created.rootId, zoneId);
    const zones = await db.query<{ id: number; name: string }>(`select id, name from estimate_builder_zones order by id`);
    assert.equal(zones.rows.length, 3);
    assert.equal(zones.rows.some((row) => row.name === "End (copy)"), true);
    const copies = await db.query<{
      id: number;
      purchased: boolean;
      purchased_by: string | null;
      unit_cost: number;
      qty: number;
      builder_item_id: number;
    }>(
      `select id, purchased, purchased_by, unit_cost, qty, builder_item_id
         from line_items where purchased = false order by id`,
    );
    assert.equal(copies.rows.length, 2);
    assert.ok(copies.rows.every((row) => row.purchased === false && row.purchased_by == null));
    const original = await db.query<{ purchased: boolean; purchased_by: string }>(
      `select purchased, purchased_by from line_items where builder_item_id = $1`,
      [itemId],
    );
    assert.equal(original.rows[0]?.purchased, true);
    assert.equal(original.rows[0]?.purchased_by, "buyer-1");
    const newIds = new Set(copies.rows.map((row) => Number(row.builder_item_id)));
    assert.equal(newIds.has(itemId), false);
    const cents = copies.rows.reduce((sum, row) => sum + extendedCents(Number(row.qty), Number(row.unit_cost)), 0);
    assert.equal(cents, extendedCents(2, 10.005) + extendedCents(4, 1.25));
    const links = await db.query<{ from_item_id: number; to_item_id: number }>(
      `select from_item_id, to_item_id from estimate_builder_links order by id`,
    );
    assert.equal(links.rows.length, 3);
    const crossing = links.rows.filter((row) => newIds.has(Number(row.from_item_id)) && Number(row.to_item_id) === outsideId);
    assert.equal(crossing.length, 0);
    const audit = await db.query<{ n: number }>(`select count(*)::int as n from audit_log`);
    assert.equal(Number(audit.rows[0]?.n), 1);
    const before = Number((await db.query<{ n: number }>(`select count(*)::int as n from estimate_builder_zones`)).rows[0]?.n);
    await assert.rejects(
      db.transaction(async (tx) => {
        const txq = async <T>(text: string, params: unknown[] = []) => (await tx.query<T>(text, params)).rows;
        await applyBuilderCopy(txq, {
          userId: "shop",
          projectId,
          kind: "area",
          id: areaId,
          dx: 800,
          dy: 0,
        });
        throw new Error("stop copy");
      }),
      /stop copy/,
    );
    const after = Number((await db.query<{ n: number }>(`select count(*)::int as n from estimate_builder_zones`)).rows[0]?.n);
    assert.equal(after, before);
    const server = readFileSync(join(root, "src/lib/estimate-builder.ts"), "utf8");
    const copyStart = server.indexOf("export const copyBuilderFrame");
    const copyEnd = server.indexOf("export const resizeBuilderFrameAt");
    const copyFn = server.slice(copyStart, copyEnd);
    assert.match(copyFn, /inShopTransaction/);
    assert.doesNotMatch(copyFn, /commitMajorStep/);
    const deleteFn = server.slice(server.indexOf("export const deleteBuilderFrame"), copyStart);
    assert.match(deleteFn, /commitMajorStep/);
    assert.match(deleteFn, /builder\.area/);
  });
});
