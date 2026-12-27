import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { emptyLineHours } from "./catalog-line-hours.ts";
import {
  CATALOG_WRITE_MESSAGE,
  DEFAULT_COMPLEMENT_PCT,
  SHELL_FLOW_CYCLE,
  SHELL_PARENT_HINT,
  SYSTEM_PARENT_HINT,
  assertEstimateLocalWrite,
  builderSqlWritesCatalog,
  cleanShellAttributes,
  conveyorTotals,
  extractMuscles,
  flowLinksAfterDrag,
  formatBuilderAmps,
  formatBuilderHours,
  formatBuilderQty,
  groupShellLabor,
  rollUpMuscleEntries,
  sumBuilderHours,
  isStandaloneLabor,
  layoutBoardFrames,
  localLaborColumn,
  orderShellsByFlow,
  packShellTiles,
  parseComplementPct,
  planLoadedHierarchy,
  planSectionOrder,
  shellForEstimateLine,
  shellLaborFromAddedPart,
  shellTileFacts,
  shellUnderPoint,
  UNSECTIONED_SHELL_NAME,
  prepareShellCopy,
  SHELL_TILE_H,
  SHELL_TILE_W,
  shellWorkingLines,
  zoneNameFor,
  zonePowerRollup,
  type HierarchyItem,
  type MuscleSourceItem,
  type ShellWorkingLine,
} from "./estimate-builder-shell.ts";

const root = join(import.meta.dirname, "..", "..");

function node(id: string, sortOrder: number) {
  return { id, sortOrder };
}

function hours(partial: Partial<MuscleSourceItem["hours"]> = {}) {
  return { ...emptyLineHours(), ...partial };
}

function item(partial: Partial<MuscleSourceItem> & Pick<MuscleSourceItem, "id">): MuscleSourceItem {
  return {
    sortOrder: partial.id,
    unit: "ea",
    section: "Gear",
    partNumber: "",
    description: `Item ${partial.id}`,
    qty: 1,
    unitCost: 10,
    loadAmps: 0,
    loadType: "AC",
    hours: hours(),
    ...partial,
  };
}

describe("orderShellsByFlow", () => {
  it("follows a pure series", () => {
    const ordered = orderShellsByFlow(
      [node("C", 2), node("A", 0), node("B", 1)],
      [
        { fromId: "A", toId: "B" },
        { fromId: "B", toId: "C" },
      ],
    );
    assert.deepEqual(ordered, { ok: true, ids: ["A", "B", "C"] });
  });

  it("takes the longest parallel branch first, then the shorter one", () => {
    const ordered = orderShellsByFlow(
      [node("A", 0), node("B", 1), node("C", 2), node("D", 3), node("E", 4)],
      [
        { fromId: "A", toId: "B" },
        { fromId: "B", toId: "C" },
        { fromId: "C", toId: "D" },
        { fromId: "A", toId: "E" },
      ],
    );
    assert.deepEqual(ordered, { ok: true, ids: ["A", "B", "C", "D", "E"] });
  });

  it("walks nested parallel branches by length, then the prior sort order", () => {
    const ordered = orderShellsByFlow(
      [node("A", 0), node("B", 1), node("C", 2), node("G", 3), node("D", 4), node("E", 5), node("F", 6)],
      [
        { fromId: "A", toId: "B" },
        { fromId: "B", toId: "C" },
        { fromId: "C", toId: "G" },
        { fromId: "A", toId: "D" },
        { fromId: "B", toId: "E" },
        { fromId: "E", toId: "F" },
      ],
    );
    assert.deepEqual(ordered, { ok: true, ids: ["A", "B", "C", "G", "E", "F", "D"] });
  });

  it("puts every island after the connected shells, in the existing sort order", () => {
    const ordered = orderShellsByFlow(
      [node("Z", 5), node("A", 0), node("Y", 4), node("B", 1)],
      [{ fromId: "A", toId: "B" }],
    );
    assert.deepEqual(ordered, { ok: true, ids: ["A", "B", "Y", "Z"] });
  });

  it("breaks a length tie with the earlier section sort, then the id", () => {
    const bySort = orderShellsByFlow(
      [node("P", 10), node("Q", 11), node("R", 1), node("S", 2)],
      [
        { fromId: "P", toId: "Q" },
        { fromId: "R", toId: "S" },
      ],
    );
    assert.deepEqual(bySort, { ok: true, ids: ["R", "S", "P", "Q"] });
    const byId = orderShellsByFlow(
      [node("b", 0), node("a", 0), node("c", 1), node("d", 1)],
      [
        { fromId: "b", toId: "d" },
        { fromId: "a", toId: "c" },
      ],
    );
    assert.deepEqual(byId, { ok: true, ids: ["a", "c", "b", "d"] });
  });

  it("orders a fan-in by the longest path and then the unused branch", () => {
    const ordered = orderShellsByFlow(
      [node("A", 0), node("B", 1), node("C", 2), node("D", 3)],
      [
        { fromId: "A", toId: "B" },
        { fromId: "B", toId: "D" },
        { fromId: "A", toId: "C" },
        { fromId: "C", toId: "D" },
      ],
    );
    assert.deepEqual(ordered, { ok: true, ids: ["A", "B", "D", "C"] });
  });

  it("rejects a cycle and returns instead of looping", () => {
    const started = Date.now();
    const ordered = orderShellsByFlow(
      [node("A", 0), node("B", 1), node("C", 2)],
      [
        { fromId: "A", toId: "B" },
        { fromId: "B", toId: "C" },
        { fromId: "C", toId: "A" },
      ],
    );
    assert.equal(Date.now() - started < 1000, true);
    assert.deepEqual(ordered, { ok: false, error: SHELL_FLOW_CYCLE });
  });

  it("leaves section sort untouched when the series chain matches the current order", () => {
    const plan = planSectionOrder({
      sections: [
        { id: 1, sortOrder: 0 },
        { id: 2, sortOrder: 1 },
        { id: 3, sortOrder: 2 },
      ],
      shells: [
        { id: 10, sectionId: 1, sortOrder: 0 },
        { id: 11, sectionId: 2, sortOrder: 1 },
        { id: 12, sectionId: 3, sortOrder: 2 },
      ],
      links: [
        { fromId: 10, toId: 11 },
        { fromId: 11, toId: 12 },
      ],
    });
    assert.deepEqual(plan, { ok: true, updates: [] });
  });

  it("rewrites section sort to the longest path, with islands last", () => {
    const plan = planSectionOrder({
      sections: [
        { id: 1, sortOrder: 0 },
        { id: 2, sortOrder: 1 },
        { id: 3, sortOrder: 2 },
        { id: 4, sortOrder: 3 },
      ],
      shells: [
        { id: 10, sectionId: 1, sortOrder: 0 },
        { id: 11, sectionId: 2, sortOrder: 1 },
        { id: 12, sectionId: 3, sortOrder: 2 },
        { id: 13, sectionId: 4, sortOrder: 3 },
      ],
      links: [
        { fromId: 10, toId: 12 },
        { fromId: 12, toId: 11 },
      ],
    });
    assert.deepEqual(plan, {
      ok: true,
      updates: [
        { id: 1, sortOrder: 0 },
        { id: 3, sortOrder: 1 },
        { id: 2, sortOrder: 2 },
        { id: 4, sortOrder: 3 },
      ],
    });
  });
});

describe("muscles", () => {
  it("pulls standalone labor lines out and keeps hour buckets on material lines", () => {
    const motor = item({
      id: 1,
      sortOrder: 0,
      partNumber: "MTR-1",
      description: "Motor",
      qty: 2,
      unitCost: 40,
      loadAmps: 12,
      loadType: "AC",
      hours: hours({ engHours: 1.5, shopHours: 2 }),
    });
    const photo = item({
      id: 2,
      sortOrder: 1,
      partNumber: "PE-1",
      description: "Photo eye",
      qty: 1,
      unitCost: 25,
      loadAmps: 0.4,
      loadType: "DC",
      hours: hours({ engHours: 0.5, suDbHours: 1 }),
    });
    const engineering = item({
      id: 3,
      sortOrder: 2,
      unit: "hr",
      section: "Labor",
      description: "Controls Engineer",
      qty: 6,
      unitCost: 95,
      partSection: "Labor",
    });
    const startup = item({
      id: 4,
      sortOrder: 3,
      unit: "hr",
      section: "Labor",
      description: "Startup / Debug Engineer",
      qty: 4,
      laborRate: true,
    });
    const cad = item({
      id: 5,
      sortOrder: 4,
      unit: "hr",
      section: "Gear",
      description: "CAD Design Service",
      partNumber: "CAD Updates",
      qty: 3,
      priceList: "Labor rates",
    });
    const extracted = extractMuscles([cad, photo, engineering, motor, startup], ["Controls Engineer"]);
    assert.deepEqual(extracted.interiorIds, [1, 2]);
    const byKey = new Map(extracted.muscles.map((muscle) => [muscle.laborKey, muscle]));
    assert.deepEqual(
      byKey.get("eng")?.entries.map((entry) => entry.itemId),
      [1, 2, 3],
    );
    assert.equal(byKey.get("eng")?.entries.find((entry) => entry.itemId === 1)?.source, "bucket");
    assert.equal(byKey.get("eng")?.entries.find((entry) => entry.itemId === 3)?.source, "standalone");
    assert.equal(byKey.get("eng")?.entries.find((entry) => entry.itemId === 1)?.hours, 3);
    assert.deepEqual(
      byKey.get("shop")?.entries.map((entry) => entry.itemId),
      [1],
    );
    assert.equal(byKey.get("shop")?.totalHours, 4);
    assert.deepEqual(
      byKey.get("su_db")?.entries.map((entry) => [entry.itemId, entry.source]),
      [
        [2, "bucket"],
        [4, "standalone"],
      ],
    );
    assert.equal(byKey.get("cad")?.entries[0]?.itemId, 5);
    assert.equal(byKey.get("cad")?.entries[0]?.source, "standalone");
    const totals = conveyorTotals([motor, photo, engineering], "conveyor");
    assert.equal(totals.ac, 12);
    assert.equal(totals.dc, 0.4);
    assert.equal(totals.materialCost, 105);
    assert.equal(conveyorTotals([motor], "general").ac, null);
    assert.deepEqual(zonePowerRollup([{ shellType: "conveyor", ac: 12, dc: 0.4 }, { shellType: "general", ac: null, dc: null }]), {
      ac: 12,
      dc: 0.4,
    });
  });

  it("recognizes catalog labor, hour units, and labor-rate names", () => {
    assert.equal(isStandaloneLabor({ unit: "ea", section: "Labor", description: "Relay" }), false);
    assert.equal(isStandaloneLabor({ unit: "hr", section: "Labor", description: "Hours" }), true);
    assert.equal(isStandaloneLabor({ unit: "ea", partSection: "Labor", description: "Engineering" }), true);
    assert.equal(isStandaloneLabor({ unit: "hr", priceList: "Labor rates", description: "CAD Updates" }), true);
    assert.equal(isStandaloneLabor({ unit: "ea", description: "Startup Debug" }, ["Startup Debug"]), true);
    assert.equal(zoneNameFor(["North", ""]), "North");
    assert.equal(zoneNameFor(["North", "South"]), "Zone 1");
    assert.equal(zoneNameFor([]), "Zone 1");
  });
});

describe("muscle complement and drag links", () => {
  it("accepts a complement from 1 to 99 and rejects 0 and 100", () => {
    assert.equal(parseComplementPct(DEFAULT_COMPLEMENT_PCT).ok, true);
    assert.deepEqual(parseComplementPct("1"), { ok: true, pct: 1 });
    assert.deepEqual(parseComplementPct("99"), { ok: true, pct: 99 });
    assert.equal(parseComplementPct("0").ok, false);
    assert.equal(parseComplementPct("100").ok, false);
    assert.equal(parseComplementPct("50.5").ok, false);
    assert.equal(parseComplementPct("").ok, false);
  });

  it("breaks a flow link when a shell is dragged away from its neighbor", () => {
    const moved = flowLinksAfterDrag({
      kind: "shell",
      id: "b",
      parentId: "zone-1",
      from: { x: 200, y: 40 },
      to: { x: 200, y: 320 },
      peers: [
        { id: "a", parentId: "zone-1", x: 40, y: 40 },
        { id: "b", parentId: "zone-1", x: 200, y: 40 },
      ],
      links: [{ id: "link-1", fromId: "a", toId: "b" }],
    });
    assert.deepEqual(moved.unlinkIds, ["link-1"]);
    assert.equal(moved.hint, "");
  });

  it("links a drop beside a shell in the same zone and refuses a different zone", () => {
    const same = flowLinksAfterDrag({
      kind: "shell",
      id: "b",
      parentId: "zone-1",
      from: { x: 800, y: 40 },
      to: { x: 100, y: 40 },
      peers: [
        { id: "a", parentId: "zone-1", x: 40, y: 40 },
        { id: "b", parentId: "zone-1", x: 800, y: 40 },
      ],
      links: [],
    });
    assert.deepEqual(same.unlinkIds, []);
    assert.equal(same.linkFrom, "a");
    assert.equal(same.linkTo, "b");
    assert.equal(same.hint, "");
    const other = flowLinksAfterDrag({
      kind: "shell",
      id: "b",
      parentId: "zone-2",
      from: { x: 800, y: 40 },
      to: { x: 100, y: 40 },
      peers: [
        { id: "a", parentId: "zone-1", x: 40, y: 40 },
        { id: "b", parentId: "zone-2", x: 800, y: 40 },
      ],
      links: [],
    });
    assert.equal(other.linkTo, null);
    assert.equal(other.hint, SHELL_PARENT_HINT);
    const systems = flowLinksAfterDrag({
      kind: "system",
      id: "s2",
      parentId: "area-2",
      from: { x: 900, y: 20 },
      to: { x: 80, y: 20 },
      peers: [
        { id: "s1", parentId: "area-1", x: 20, y: 20 },
        { id: "s2", parentId: "area-2", x: 900, y: 20 },
      ],
      links: [],
    });
    assert.equal(systems.linkTo, null);
    assert.equal(systems.hint, SYSTEM_PARENT_HINT);
  });
});

describe("local estimate edits", () => {
  it("refuses a catalog write and allows an estimate line update", () => {
    assert.equal(builderSqlWritesCatalog("update parts set labor_hours = 4 where id = 1"), true);
    assert.equal(builderSqlWritesCatalog("insert into price_lists (shop_id) values ('shop')"), true);
    assert.equal(builderSqlWritesCatalog("delete from price_list_rows where id = 1"), true);
    assert.equal(builderSqlWritesCatalog("update line_items set eng_hours = 2 where id = 1"), false);
    assert.equal(builderSqlWritesCatalog("update estimate_builder_items set qty = 3 where id = 1"), false);
    assert.throws(() => assertEstimateLocalWrite("update parts set description = 'Changed'"), { message: CATALOG_WRITE_MESSAGE });
    assert.doesNotThrow(() => assertEstimateLocalWrite("update line_items set qty = 4 where id = 9"));
    assert.equal(localLaborColumn("eng", "bucket"), "eng_hours");
    assert.equal(localLaborColumn("su_db", "bucket"), "su_db_hours");
    assert.equal(localLaborColumn("cad", "standalone"), "qty");
    assert.equal(localLaborColumn("cad", "bucket"), null);
    const db = readFileSync(join(root, "src/lib/estimate-builder-db.ts"), "utf8");
    const hierarchy = readFileSync(join(root, "src/lib/estimate-builder-hierarchy.ts"), "utf8");
    assert.equal(builderSqlWritesCatalog(db), false);
    assert.equal(builderSqlWritesCatalog(hierarchy), false);
  });

  it("keeps shell attributes and lays sections into area, system, and zone frames", () => {
    assert.deepEqual(cleanShellAttributes([{ key: " hp ", value: " 5 " }, { key: "", value: "" }]), [{ key: "hp", value: "5" }]);
    const gear: HierarchyItem = {
      ...item({ id: 1, sortOrder: 0, partNumber: "MTR-1", description: "Motor", hours: hours({ shopHours: 2 }) }),
      powerZone: "",
      sectionName: "Gear",
    };
    const panel: HierarchyItem = {
      ...item({ id: 2, sortOrder: 1, partNumber: "PE-1", description: "Photo eye" }),
      powerZone: "South",
      sectionName: "Panel",
    };
    const plan = planLoadedHierarchy({
      sections: [
        { id: 1, name: "Gear", sortOrder: 0 },
        { id: 2, name: "Panel", sortOrder: 1 },
      ],
      items: [gear, panel],
    });
    assert.equal(plan.area.name, "Area 1");
    assert.equal(plan.system.name, "System 1");
    assert.deepEqual(
      plan.zones.map((zone) => zone.name),
      ["Zone 1", "South"],
    );
    assert.deepEqual(
      plan.shells.map((shell) => shell.name),
      ["Gear", "Panel"],
    );
    assert.equal(plan.flow.length, 1);
    assert.equal(plan.chains.length, 0);
    assert.equal(plan.muscles[0]?.laborKey, "shop");
    const gearItem = plan.items.find((row) => row.id === 1);
    const muscle = plan.muscles[0];
    assert.ok(gearItem && muscle);
    assert.ok(muscle.x > gearItem.x);
  });
});

describe("builder shell migration", () => {
  it("adds the hierarchy tables without dropping rows", () => {
    const sql = readFileSync(join(root, "migrations/0230_estimate_builder_shells.sql"), "utf8");
    assert.match(sql, /set local lock_timeout = '5s'/);
    assert.match(sql, /set local statement_timeout = '3min'/);
    assert.match(sql, /create table if not exists estimate_builder_areas/);
    assert.match(sql, /create table if not exists estimate_builder_systems/);
    assert.match(sql, /create table if not exists estimate_builder_zones/);
    assert.match(sql, /create table if not exists estimate_builder_shells/);
    assert.match(sql, /create table if not exists estimate_builder_shell_attrs/);
    assert.match(sql, /create table if not exists estimate_builder_muscles/);
    assert.match(sql, /create table if not exists estimate_builder_muscle_entries/);
    assert.match(sql, /create table if not exists estimate_builder_muscle_links/);
    assert.match(sql, /create table if not exists estimate_builder_flow_links/);
    assert.match(sql, /shell_type text not null default 'conveyor'/);
    assert.match(sql, /complement_pct > 0 and complement_pct < 100/);
    const executable = sql.replace(/--.*$/gm, "");
    assert.doesNotMatch(executable, /drop table/i);
    const registry = readFileSync(join(root, "src/lib/company-archive-registry.ts"), "utf8");
    for (const name of [
      "estimate_builder_areas",
      "estimate_builder_systems",
      "estimate_builder_zones",
      "estimate_builder_shells",
      "estimate_builder_shell_attrs",
      "estimate_builder_muscles",
      "estimate_builder_muscle_entries",
      "estimate_builder_muscle_links",
      "estimate_builder_flow_links",
    ]) {
      assert.match(registry, new RegExp(`table\\("${name}"`));
    }
  });
});

describe("shell tiles and labor groups", () => {
  it("rounds hours to cents of an hour and amps without binary junk", () => {
    assert.equal(formatBuilderHours(99.43000000000002), "99.43");
    assert.equal(formatBuilderHours(563.5000000000001), "563.50");
    assert.equal(formatBuilderHours(0), "0.00");
    assert.equal(formatBuilderAmps(12.50000000000001), "12.5");
    assert.equal(formatBuilderAmps(99), "99");
    assert.equal(formatBuilderAmps(1.2 + 1.3), "2.5");
  });

  it("groups labor by type, highest hours first, and repeats a part under each type", () => {
    const lines: ShellWorkingLine[] = [
      {
        itemId: 1,
        partNumber: "GM-1",
        description: "Gear motor",
        qty: 1,
        unit: "ea",
        unitCost: 10,
        kind: "part",
        labor: [
          { laborKey: "eng", label: "EN", source: "bucket", hours: 10 },
          { laborKey: "shop", label: "SH", source: "bucket", hours: 2 },
        ],
      },
      {
        itemId: 2,
        partNumber: "PE-1",
        description: "Photo eye",
        qty: 2,
        unit: "ea",
        unitCost: 4,
        kind: "part",
        labor: [{ laborKey: "eng", label: "EN", source: "bucket", hours: 1.5 }],
      },
      {
        itemId: 3,
        partNumber: "",
        description: "CAD",
        qty: 1,
        unit: "hr",
        unitCost: 0,
        kind: "labor",
        labor: [{ laborKey: "cad", label: "CAD", source: "standalone", hours: 40 }],
      },
    ];
    const groups = groupShellLabor(lines);
    assert.deepEqual(
      groups.map((group) => group.laborKey),
      ["cad", "eng", "shop"],
    );
    assert.equal(groups[0]?.totalHours, 40);
    assert.equal(groups[1]?.totalHours, 11.5);
    assert.deepEqual(
      groups[1]?.lines.map((line) => line.hours),
      [10, 1.5],
    );
    assert.equal(groups[1]?.lines[0]?.itemId, 1);
    assert.equal(groups[2]?.lines[0]?.itemId, 1);
    assert.equal(groups[1]?.lines.filter((line) => line.itemId === 1).length, 1);
    assert.equal(groups[2]?.lines.filter((line) => line.itemId === 1).length, 1);
    assert.equal(groups[1]?.rows.length, 2);
    assert.equal(sumBuilderHours(groups[1]?.rows.map((row) => row.hours) ?? []), groups[1]?.totalHours);
  });

  it("rolls duplicate labor rows up without changing the hour or quantity totals", () => {
    const lines: ShellWorkingLine[] = [
      {
        itemId: 1,
        catalogId: 10,
        partNumber: "GM-1",
        description: "Gear motor",
        qty: 2,
        unit: "ea",
        unitCost: 10,
        kind: "part",
        labor: [
          { laborKey: "eng", label: "EN", source: "bucket", hours: 1.5 },
          { laborKey: "su_db", label: "SU/DB", source: "bucket", hours: 2 },
        ],
      },
      {
        itemId: 2,
        catalogId: 10,
        partNumber: "GM-1A",
        description: "Gear motor, revised",
        qty: 3,
        unit: "ea",
        unitCost: 11,
        kind: "part",
        labor: [
          { laborKey: "eng", label: "EN", source: "bucket", hours: 1.25 },
          { laborKey: "su_db", label: "SU/DB", source: "bucket", hours: 0.5 },
        ],
      },
      {
        itemId: 3,
        catalogId: 11,
        partNumber: "GM-1",
        description: "Gear motor",
        qty: 1,
        unit: "ea",
        unitCost: 9,
        kind: "part",
        labor: [{ laborKey: "eng", label: "EN", source: "bucket", hours: 4 }],
      },
      {
        itemId: 4,
        catalogId: null,
        partNumber: "PE-9",
        description: "Photo eye",
        qty: 4,
        unit: "ea",
        unitCost: 4,
        kind: "part",
        labor: [{ laborKey: "eng", label: "EN", source: "bucket", hours: 0.5 }],
      },
      {
        itemId: 5,
        partNumber: "pe-9",
        description: "photo eye",
        qty: 1,
        unit: "ea",
        unitCost: 4,
        kind: "part",
        labor: [{ laborKey: "eng", label: "EN", source: "bucket", hours: 0.25 }],
      },
      {
        itemId: 6,
        partNumber: "PE-9",
        description: "Photo eye spare",
        qty: 1,
        unit: "ea",
        unitCost: 4,
        kind: "part",
        labor: [{ laborKey: "eng", label: "EN", source: "bucket", hours: 0.25 }],
      },
    ];
    const beforeHours = sumBuilderHours(lines.flatMap((line) => line.labor.map((entry) => entry.hours)));
    const beforeQty = lines.reduce((sum, line) => sum + line.qty, 0);
    const groups = groupShellLabor(lines);
    assert.deepEqual(
      groups.map((group) => group.laborKey),
      ["eng", "su_db"],
    );
    const eng = groups[0];
    const startup = groups[1];
    assert.ok(eng && startup);
    assert.equal(eng.rows.length, 4);
    assert.equal(startup.rows.length, 1);
    const merged = eng.rows.find((row) => row.catalogId === 10);
    const otherPart = eng.rows.find((row) => row.catalogId === 11);
    const eyes = eng.rows.find((row) => row.catalogId == null && row.partNumber.toLowerCase() === "pe-9" && row.description.toLowerCase() === "photo eye");
    const spare = eng.rows.find((row) => row.description === "Photo eye spare");
    assert.equal(merged?.count, 2);
    assert.equal(merged?.qty, 5);
    assert.equal(merged?.hours, 2.75);
    assert.deepEqual(merged?.members.map((member) => member.itemId), [1, 2]);
    assert.equal(otherPart?.count, 1);
    assert.equal(otherPart?.hours, 4);
    assert.equal(eyes?.count, 2);
    assert.equal(eyes?.qty, 5);
    assert.equal(eyes?.hours, 0.75);
    assert.equal(spare?.count, 1);
    const startupRow = startup.rows[0];
    assert.equal(startupRow?.catalogId, 10);
    assert.equal(startupRow?.count, 2);
    assert.equal(startupRow?.qty, 5);
    assert.equal(startupRow?.hours, 2.5);
    assert.equal(startup.lines.filter((line) => line.itemId === 1 || line.itemId === 2).length, 2);
    const rolledHours = sumBuilderHours(groups.flatMap((group) => group.rows.map((row) => row.hours)));
    const flatHours = sumBuilderHours(groups.flatMap((group) => group.lines.map((line) => line.hours)));
    assert.equal(rolledHours, flatHours);
    assert.equal(rolledHours, beforeHours);
    assert.equal(sumBuilderHours(groups.map((group) => group.totalHours)), beforeHours);
    for (const group of groups) {
      assert.equal(sumBuilderHours(group.rows.map((row) => row.hours)), group.totalHours);
      assert.equal(
        group.rows.reduce((sum, row) => sum + row.qty, 0),
        group.lines.reduce((sum, line) => sum + line.qty, 0),
      );
    }
    const rolledQty = groups.reduce((sum, group) => sum + group.rows.reduce((inner, row) => inner + row.qty, 0), 0);
    const flatQty = groups.reduce((sum, group) => sum + group.lines.reduce((inner, line) => inner + line.qty, 0), 0);
    assert.equal(rolledQty, flatQty);
    assert.equal(formatBuilderQty(merged?.qty ?? 0), "5");
    const prepared = prepareShellCopy(lines);
    assert.equal(prepared.ok, true);
    if (!prepared.ok) return;
    assert.equal(prepared.lines.length, lines.length);
    assert.equal(
      sumBuilderHours(prepared.lines.flatMap((line) => line.labor.map((entry) => entry.hours))),
      beforeHours,
    );
    assert.equal(
      prepared.lines.reduce((sum, line) => sum + line.qty, 0),
      beforeQty,
    );
    const loaded = shellWorkingLines(
      1,
      [
        { id: 1, shellId: 1, partId: 10, partNumber: "GM-1", name: "Gear motor", qty: 2, unit: "ea", unitCost: 10 },
        { id: 2, shellId: 1, partId: 10, partNumber: "GM-1", name: "Gear motor", qty: 3, unit: "ea", unitCost: 10 },
      ],
      [
        {
          shellId: 1,
          laborKey: "eng",
          label: "EN",
          entries: [
            { itemId: 1, source: "bucket", hours: 1.5, label: "GM-1" },
            { itemId: 2, source: "bucket", hours: 1.25, label: "GM-1" },
          ],
        },
        {
          shellId: 1,
          laborKey: "su_db",
          label: "SU/DB",
          entries: [
            { itemId: 1, source: "bucket", hours: 2, label: "GM-1" },
            { itemId: 2, source: "bucket", hours: 0.5, label: "GM-1" },
          ],
        },
      ],
    );
    assert.equal(loaded[0]?.catalogId, 10);
    const fromShell = groupShellLabor(loaded);
    assert.equal(fromShell.find((group) => group.laborKey === "eng")?.rows[0]?.count, 2);
    assert.equal(fromShell.find((group) => group.laborKey === "su_db")?.rows[0]?.count, 2);
    assert.equal(fromShell.find((group) => group.laborKey === "eng")?.rows.length, 1);
    const muscleRows = rollUpMuscleEntries(
      [
        { id: 11, itemId: 1, source: "bucket", hours: 1.5, qty: 2, label: "GM-1" },
        { id: 12, itemId: 2, source: "bucket", hours: 2, qty: 3, label: "GM-1A" },
        { id: 13, itemId: 3, source: "bucket", hours: 4, qty: 1, label: "GM-1" },
        { id: 14, itemId: 8, source: "bucket", hours: 1, qty: 1, label: "Relay" },
        { id: 15, itemId: 9, source: "bucket", hours: 0.5, qty: 2, label: "Relay" },
        { id: 16, itemId: 1, source: "standalone", hours: 8, qty: 1, label: "GM-1" },
      ],
      [
        { id: 1, partId: 10, partNumber: "GM-1", name: "Gear motor" },
        { id: 2, partId: 10, partNumber: "GM-1A", name: "Gear motor, revised" },
        { id: 3, partId: 11, partNumber: "GM-1", name: "Gear motor" },
      ],
    );
    assert.equal(muscleRows.length, 4);
    const muscleMerged = muscleRows.find((row) => row.catalogId === 10 && row.kind === "part");
    assert.equal(muscleMerged?.count, 2);
    assert.equal(muscleMerged?.hours, 3.5);
    assert.equal(muscleMerged?.qty, 5);
    assert.equal(muscleRows.find((row) => row.catalogId === 11)?.count, 1);
    assert.equal(muscleRows.find((row) => row.kind === "labor")?.hours, 8);
    assert.equal(muscleRows.find((row) => row.description === "Relay")?.count, 2);
    assert.equal(muscleRows.find((row) => row.description === "Relay")?.hours, 1.5);
    const muscleHours = sumBuilderHours(muscleRows.map((row) => row.hours));
    assert.equal(muscleHours, sumBuilderHours([1.5, 2, 4, 1, 0.5, 8]));
  });

  it("rolls an added part into the shell labor list without changing the hour total", () => {
    const added = shellLaborFromAddedPart({
      catalogId: 10,
      partNumber: "GM-1",
      description: "Gear motor",
      qty: 2,
      unit: "ea",
      unitCost: 120,
      hours: { ...emptyLineHours(), engHours: 1.25, suDbHours: 0.5 },
    });
    assert.equal(added.labor.find((entry) => entry.laborKey === "eng")?.hours, 2.5);
    assert.equal(added.labor.find((entry) => entry.laborKey === "su_db")?.hours, 1);
    const existing: ShellWorkingLine = {
      itemId: 1,
      catalogId: 10,
      partNumber: "GM-1",
      description: "Gear motor",
      qty: 1,
      unit: "ea",
      unitCost: 120,
      kind: "part",
      labor: [
        { laborKey: "eng", label: "EN", source: "bucket", hours: 1.5 },
        { laborKey: "su_db", label: "SU/DB", source: "bucket", hours: 2 },
      ],
    };
    const before = sumBuilderHours([1.5, 2.5, 2, 1]);
    const groups = groupShellLabor([existing, added]);
    assert.equal(sumBuilderHours(groups.map((group) => group.totalHours)), before);
    const eng = groups.find((group) => group.laborKey === "eng");
    const startup = groups.find((group) => group.laborKey === "su_db");
    assert.equal(eng?.rows.length, 1);
    assert.equal(eng?.rows[0]?.count, 2);
    assert.equal(eng?.rows[0]?.qty, 3);
    assert.equal(eng?.rows[0]?.hours, 4);
    assert.equal(startup?.rows[0]?.count, 2);
    assert.equal(startup?.rows[0]?.hours, 3);
    assert.equal(startup?.rows[0]?.qty, 3);
    for (const group of groups) {
      assert.equal(sumBuilderHours(group.rows.map((row) => row.hours)), group.totalHours);
      assert.equal(sumBuilderHours(group.lines.map((line) => line.hours)), group.totalHours);
    }
  });

  it("lays shell tiles in series order at a fixed size with no overlap", () => {
    const boxes = layoutBoardFrames({
      areas: [{ id: 1, name: "Area 1", x: 24, y: 24 }],
      systems: [{ id: 1, name: "System 1", areaId: 1, x: 40, y: 66 }],
      zones: [{ id: 1, name: "Zone 1", systemId: 1, x: 56, y: 120 }],
      shells: [
        { id: 1, name: "Gear", zoneId: 1, x: 4000, y: 900, sortOrder: 0 },
        { id: 2, name: "Material", zoneId: 1, x: 4100, y: 900, sortOrder: 1 },
      ],
      flowLinks: [{ fromId: 1, toId: 2 }],
      items: [
        { shellId: 1, x: 4000, y: 900 },
        { shellId: 1, x: 5200, y: 900 },
      ],
      muscles: [{ shellId: 1, x: 6000, y: 900 }],
    });
    const tiles = boxes.filter((box) => box.kind === "shell");
    assert.equal(tiles.length, 2);
    for (const tile of tiles) {
      assert.equal(tile.w, SHELL_TILE_W);
      assert.equal(tile.h, SHELL_TILE_H);
    }
    const gear = tiles.find((tile) => tile.name === "Gear");
    const material = tiles.find((tile) => tile.name === "Material");
    assert.ok(gear && material);
    assert.ok(gear.x + gear.w <= material.x);
    assert.equal(gear.y, material.y);
    assert.equal(material.x, gear.x + SHELL_TILE_W + 40);
    assert.ok(gear.x < 500);
    const packed = packShellTiles({
      zones: [{ id: 1, x: 0, y: 0 }],
      shells: [
        { id: 2, zoneId: 1, sortOrder: 0 },
        { id: 1, zoneId: 1, sortOrder: 1 },
      ],
      links: [{ fromId: 1, toId: 2 }],
    });
    assert.ok((packed.get(1)?.x ?? 0) < (packed.get(2)?.x ?? 0));
  });

  it("keeps the shell copy off estimate lines", () => {
    const hierarchy = readFileSync(join(root, "src/lib/estimate-builder-hierarchy.ts"), "utf8");
    const start = hierarchy.indexOf("function assertShellCopySql");
    const end = hierarchy.indexOf("async function moveSystem");
    const body = hierarchy.slice(start, end);
    assert.ok(start > 0 && end > start);
    assert.doesNotMatch(body, /\bline_items\b/);
    assert.match(body, /estimate_builder_items/);
    assert.match(body, /estimate_builder_muscle_entries/);
    const canvas = readFileSync(join(root, "src/components/estimate-builder-canvas.tsx"), "utf8");
    assert.match(canvas, /pointerGesture/);
    assert.match(canvas, /builder-shell-tile/);
    assert.doesNotMatch(canvas, /builder-muscle/);
    const pop = readFileSync(join(root, "src/components/estimate-builder-shell-popout.tsx"), "utf8");
    assert.match(pop, /BUILDER_WORKING_COPY_NOTE/);
    assert.match(pop, /Save working copy/);
    assert.match(pop, /group\.rows/);
    assert.match(pop, /builder-labor-count/);
    assert.match(pop, /PartPicker/);
    assert.match(pop, /addLineData\(/);
    assert.match(pop, /addLine\(/);
    assert.match(pop, /adoptBuilderShellLine/);
    const addAt = pop.indexOf('data-testid="builder-shell-add-part"');
    const tableAt = pop.indexOf("<table");
    assert.ok(addAt > 0 && tableAt > addAt);
    assert.doesNotMatch(pop, /line_items/);
    const laborAt = pop.indexOf('data-testid="builder-shell-labor"');
    const laborEnd = pop.indexOf('data-testid="builder-shell-total"');
    const labor = pop.slice(laborAt, laborEnd);
    assert.ok(laborAt > 0 && laborEnd > laborAt);
    assert.doesNotMatch(labor, /overflow-|max-h-/);
    assert.doesNotMatch(labor, /Add part/);
    const builder = readFileSync(join(root, "src/components/estimate-builder.tsx"), "utf8");
    assert.match(builder, /rollUpMuscleEntries/);
    const muscleAt = builder.indexOf('data-testid="builder-muscle-labor"');
    const muscleEnd = builder.indexOf("Complement link");
    const muscle = builder.slice(muscleAt, muscleEnd);
    assert.ok(muscleAt > 0 && muscleEnd > muscleAt);
    assert.doesNotMatch(muscle, /overflow-|max-h-/);
    const slicer = readFileSync(join(root, "src/components/material-summary-popout.tsx"), "utf8");
    assert.doesNotMatch(slicer, /Save working copy|saveBuilderShellCopy/);
    const rejected = prepareShellCopy([
      {
        itemId: null,
        partNumber: "GM-1",
        description: "Gear motor",
        qty: 0,
        unit: "ea",
        unitCost: 1,
        kind: "part",
        labor: [],
      },
    ]);
    assert.equal(rejected.ok, false);
  });
});

describe("shell working copy rows", () => {
  it("writes builder tables and leaves estimate lines unchanged", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { saveShellWorkingCopy } = await import("./estimate-builder-hierarchy.ts");
    const db = new PGlite();
    try {
      await db.exec(`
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
          section text not null default 'Material',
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
        insert into projects (user_id, number, name) values ('shop', 'draft-copy', 'Panel build');
      `);
      const apply = [readFileSync(join(root, "migrations/0228_estimate_builder.sql"), "utf8"), readFileSync(join(root, "migrations/0229_estimate_builder_qty.sql"), "utf8"), readFileSync(join(root, "migrations/0230_estimate_builder_shells.sql"), "utf8")].join("\n");
      await db.exec(`begin;\n${apply}\ncommit;`);
      const project = await db.query<{ id: number }>(`select id from projects`);
      const projectId = Number(project.rows[0]?.id);
      const area = await db.query<{ id: number }>(
        `insert into estimate_builder_areas (user_id, project_id, name, pos_x, pos_y) values ('shop', $1, 'Area 1', 24, 24) returning id`,
        [projectId],
      );
      const system = await db.query<{ id: number }>(
        `insert into estimate_builder_systems (user_id, project_id, area_id, name, pos_x, pos_y)
         values ('shop', $1, $2, 'System 1', 40, 66) returning id`,
        [projectId, Number(area.rows[0]?.id)],
      );
      const zone = await db.query<{ id: number }>(
        `insert into estimate_builder_zones (user_id, project_id, system_id, name, pos_x, pos_y)
         values ('shop', $1, $2, 'Zone 1', 56, 120) returning id`,
        [projectId, Number(system.rows[0]?.id)],
      );
      const shell = await db.query<{ id: number }>(
        `insert into estimate_builder_shells (user_id, project_id, zone_id, name, shell_type, pos_x, pos_y)
         values ('shop', $1, $2, 'Gear', 'conveyor', 80, 160) returning id`,
        [projectId, Number(zone.rows[0]?.id)],
      );
      const shellId = Number(shell.rows[0]?.id);
      const item = await db.query<{ id: number }>(
        `insert into estimate_builder_items (
           user_id, project_id, shell_id, source_kind, part_number, name, unit, unit_cost, qty, belongs_to
         ) values ('shop', $1, $2, 'part', 'GM-1', 'Gear motor', 'ea', 10, 2, 'Gear') returning id`,
        [projectId, shellId],
      );
      const itemId = Number(item.rows[0]?.id);
      await db.query(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, eng_hours, shop_hours, builder_item_id
         ) values ('shop', $1, 'Gear', 'GM-1', 'Gear motor', 2, 'ea', 10, 0, 4, 3, $2)`,
        [projectId, itemId],
      );
      const muscle = await db.query<{ id: number }>(
        `insert into estimate_builder_muscles (user_id, project_id, shell_id, labor_key, label, pos_x, pos_y)
         values ('shop', $1, $2, 'shop', 'SH', 0, 0) returning id`,
        [projectId, shellId],
      );
      await db.query(
        `insert into estimate_builder_muscle_entries (muscle_id, item_id, source, hours, qty, label)
         values ($1, $2, 'bucket', 3, 2, 'GM-1')`,
        [Number(muscle.rows[0]?.id), itemId],
      );
      const before = await db.query(`select * from line_items order by id`);
      const q = async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows as never[];
      const loaded = shellWorkingLines(
        shellId,
        [
          {
            id: itemId,
            shellId,
            partNumber: "GM-1",
            name: "Gear motor",
            qty: 2,
            unit: "ea",
            unitCost: 10,
          },
        ],
        [
          {
            shellId,
            laborKey: "shop",
            label: "SH",
            entries: [{ itemId, source: "bucket", hours: 3, label: "GM-1" }],
          },
        ],
      );
      const edited = loaded.map((line) =>
        line.itemId === itemId
          ? {
              ...line,
              description: "Gear motor revised",
              qty: 5,
              unitCost: 12.5,
              labor: [
                { laborKey: "shop", label: "SH", source: "bucket" as const, hours: 8 },
                { laborKey: "eng", label: "EN", source: "bucket" as const, hours: 1.25 },
              ],
            }
          : line,
      );
      edited.push({
        itemId: null,
        partNumber: "",
        description: "CAD",
        qty: 1,
        unit: "hr",
        unitCost: 0,
        kind: "labor",
        labor: [{ laborKey: "cad", label: "CAD", source: "standalone", hours: 6 }],
      });
      await saveShellWorkingCopy(q, { userId: "shop", projectId, shellId, lines: edited });
      const after = await db.query(`select * from line_items order by id`);
      assert.deepEqual(after.rows, before.rows);
      const stored = await db.query<{ name: string; qty: number; unit_cost: number }>(
        `select name, qty, unit_cost from estimate_builder_items where id = $1`,
        [itemId],
      );
      assert.equal(stored.rows[0]?.name, "Gear motor revised");
      assert.equal(Number(stored.rows[0]?.qty), 5);
      assert.equal(Number(stored.rows[0]?.unit_cost), 12.5);
      const hours = await db.query<{ labor_key: string; hours: number }>(
        `select m.labor_key, e.hours
           from estimate_builder_muscle_entries e
           join estimate_builder_muscles m on m.id = e.muscle_id
          where e.item_id = $1
          order by m.labor_key`,
        [itemId],
      );
      assert.deepEqual(
        hours.rows.map((row) => [row.labor_key, Number(row.hours)]),
        [
          ["eng", 1.25],
          ["shop", 8],
        ],
      );
      const count = await db.query<{ n: number }>(`select count(*)::int as n from line_items`);
      assert.equal(Number(count.rows[0]?.n), 1);
      const added = await db.query<{ n: number }>(
        `select count(*)::int as n from estimate_builder_items where shell_id = $1 and name = 'CAD'`,
        [shellId],
      );
      assert.equal(Number(added.rows[0]?.n), 1);
      await assert.rejects(
        () => saveShellWorkingCopy(q, { userId: "other", projectId, shellId, lines: edited }),
        /not on this estimate/,
      );
      const still = await db.query(`select * from line_items order by id`);
      assert.deepEqual(still.rows, before.rows);
    } finally {
      await db.close();
    }
  });
});

describe("shell section match", () => {
  it("uses the estimate section id, not the Material cost tab", () => {
    const sections = [
      { id: 1, name: "Infeed", sortOrder: 0 },
      { id: 2, name: "Panel", sortOrder: 1 },
      { id: 3, name: "Discharge", sortOrder: 2 },
    ];
    assert.equal(shellForEstimateLine({ estimateSectionId: 2, sectionText: "Material" }, sections).name, "Panel");
    assert.equal(shellForEstimateLine({ estimateSectionId: null, sectionText: "  panel " }, sections).name, "Panel");
    assert.equal(shellForEstimateLine({ estimateSectionId: null, sectionText: "Material" }, sections).name, UNSECTIONED_SHELL_NAME);
    const plan = planLoadedHierarchy({
      sections,
      items: [
        { ...item({ id: 1, qty: 2, unitCost: 10, loadAmps: 5, loadType: "AC", hours: hours({ shopHours: 1.5 }) }), powerZone: "", sectionName: "Material", sectionId: 1 },
        { ...item({ id: 2, qty: 1, unitCost: 4, loadAmps: 2, loadType: "DC" }), powerZone: "", sectionName: "Material", sectionId: 2 },
        { ...item({ id: 3, qty: 3, unitCost: 8, loadAmps: 1, loadType: "AC" }), powerZone: "", sectionName: "Material", sectionId: 3 },
        { ...item({ id: 4, qty: 1, unitCost: 1, loadAmps: 0 }), powerZone: "", sectionName: "Material", sectionId: null },
      ],
    });
    assert.deepEqual(
      plan.shells.map((shell) => shell.name),
      ["Infeed", "Panel", "Discharge", UNSECTIONED_SHELL_NAME],
    );
    assert.equal(plan.shells.some((shell) => shell.name === "Material"), false);
    const infeed = plan.shells.find((shell) => shell.name === "Infeed");
    const muscle = plan.muscles.find((row) => row.shellKey === infeed?.key);
    assert.equal(muscle?.entries.reduce((sum, entry) => sum + entry.hours, 0), 3);
    assert.equal(shellUnderPoint([{ kind: "shell", refId: 7, x: 10, y: 10, w: 200, h: 132 }], 20, 20), 7);
    assert.equal(shellUnderPoint([{ kind: "shell", refId: 7, x: 10, y: 10, w: 200, h: 132 }], 9, 20), null);
    assert.equal(shellUnderPoint([{ kind: "zone", refId: 1, x: 0, y: 0, w: 800, h: 400 }], 20, 20), null);
  });
});

describe("load lines into section shells", () => {
  it("puts each line in its section, reseats a bad Material shell, and drops a part on a tile", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { loadBuilderBoard, loadEstimateLines, placeFromPart } = await import("./estimate-builder-db.ts");
    const { reseatLoadedShells } = await import("./estimate-builder-hierarchy.ts");
    const db = new PGlite();
    try {
      await db.exec(`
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
          is_assembly boolean not null default false,
          labor_hours double precision not null default 0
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
          section text not null default 'Material',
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
        insert into projects (user_id, number, name, bid_state) values ('shop', 'sample-shells', 'Panel build', 'draft');
        insert into parts (user_id, part_number, description, unit_cost, labor_hours) values
          ('shop', 'GM-1', 'Gear motor', 10, 1.5),
          ('shop', 'PE-1', 'Photo eye', 4, 0),
          ('shop', 'CB-4', 'Cable tray', 8, 0);
      `);
      const apply = [
        readFileSync(join(root, "migrations/0228_estimate_builder.sql"), "utf8"),
        readFileSync(join(root, "migrations/0229_estimate_builder_qty.sql"), "utf8"),
        readFileSync(join(root, "migrations/0230_estimate_builder_shells.sql"), "utf8"),
      ].join("\n");
      await db.exec(`begin;\n${apply}\ncommit;`);
      await db.query(`update parts set load_amps = 5, load_type = 'AC' where part_number = 'GM-1'`);
      await db.query(`update parts set load_amps = 2, load_type = 'DC' where part_number = 'PE-1'`);
      await db.query(`update parts set load_amps = 1, load_type = 'AC' where part_number = 'CB-4'`);
      const projectId = Number((await db.query<{ id: number }>(`select id from projects`)).rows[0]?.id);
      await db.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order) values
           ('shop', $1, 'Infeed', 0),
           ('shop', $1, 'Panel', 1),
           ('shop', $1, 'Discharge', 2)`,
        [projectId],
      );
      const sectionId = async (name: string) =>
        Number((await db.query<{ id: number }>(`select id from estimate_sections where project_id = $1 and name = $2`, [projectId, name])).rows[0]?.id);
      const infeed = await sectionId("Infeed");
      const panel = await sectionId("Panel");
      const discharge = await sectionId("Discharge");
      await db.query(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, shop_hours
         ) values
           ('shop', $1, 'Material', 'GM-1', 'Gear motor', 2, 'ea', 10, 0, $2, 1.5),
           ('shop', $1, ' panel ', 'PE-1', 'Photo eye', 1, 'ea', 4, 1, null, 0),
           ('shop', $1, 'Material', 'CB-4', 'Cable tray', 3, 'ea', 8, 2, $3, 0),
           ('shop', $1, 'Material', 'LOOSE', 'Loose device', 1, 'ea', 1, 3, null, 0)`,
        [projectId, infeed, discharge],
      );
      const q = async <T>(text: string, params: unknown[] = []) => (await db.query(text, params)).rows as T[];
      const first = await loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId });
      assert.equal(first.loaded, 4);
      const linesBefore = await db.query(`select * from line_items order by id`);
      const board = await loadBuilderBoard(q, "shop", projectId);
      assert.deepEqual(board.shells.map((shell) => shell.name), ["Infeed", "Panel", "Discharge", "Unsectioned"]);
      const shellId = (name: string) => board.shells.find((shell) => shell.name === name)?.id;
      const names = (id: number | undefined) =>
        board.items.filter((item) => item.shellId === id).map((item) => item.partNumber).sort();
      assert.deepEqual(names(shellId("Infeed")), ["GM-1"]);
      assert.deepEqual(names(shellId("Panel")), ["PE-1"]);
      assert.deepEqual(names(shellId("Discharge")), ["CB-4"]);
      assert.deepEqual(names(shellId("Unsectioned")), ["LOOSE"]);
      const infeedItems = board.items.filter((item) => item.shellId === shellId("Infeed"));
      const infeedMuscles = board.muscles.filter((muscle) => muscle.shellId === shellId("Infeed"));
      const facts = shellTileFacts({
        shellType: "conveyor",
        items: infeedItems,
        muscles: infeedMuscles,
      });
      assert.equal(facts.materialCost, 20);
      assert.equal(facts.ac, 5);
      assert.equal(facts.hours.find((row) => row.key === "shop")?.hours, 3);
      const linesAfter = await db.query(`select * from line_items order by id`);
      assert.deepEqual(linesAfter.rows, linesBefore.rows);
      const material = await db.query<{ id: number }>(
        `insert into estimate_builder_shells (user_id, project_id, zone_id, name, shell_type, pos_x, pos_y, sort_order)
         select 'shop', $1, zone_id, 'Material', 'conveyor', 48, 48, 50 from estimate_builder_shells where project_id = $1 limit 1
         returning id`,
        [projectId],
      );
      const materialId = Number(material.rows[0]?.id);
      await db.query(`update estimate_builder_items set shell_id = $1, belongs_to = 'Material' where project_id = $2`, [materialId, projectId]);
      const again = await loadEstimateLines(q, { userId: "shop", catalogUserId: "shop", projectId });
      assert.equal(again.loaded, 0);
      const reseated = await loadBuilderBoard(q, "shop", projectId);
      assert.equal(reseated.items.length, 4);
      assert.equal(reseated.shells.some((shell) => shell.name === "Material"), false);
      assert.deepEqual(
        reseated.items.filter((item) => item.shellId === reseated.shells.find((shell) => shell.name === "Infeed")?.id).map((item) => item.partNumber),
        ["GM-1"],
      );
      const linesStill = await db.query(`select * from line_items order by id`);
      assert.deepEqual(linesStill.rows, linesBefore.rows);
      const infeedShell = reseated.shells.find((shell) => shell.name === "Infeed");
      assert.ok(infeedShell);
      const part = await db.query<{ id: number }>(`select id from parts where part_number = 'GM-1'`);
      await placeFromPart(q, {
        userId: "shop",
        catalogUserId: "shop",
        projectId,
        partId: Number(part.rows[0]?.id),
        x: 10,
        y: 10,
        shellId: infeedShell.id,
      });
      const dropped = await loadBuilderBoard(q, "shop", projectId);
      const copies = dropped.items.filter((item) => item.partNumber === "GM-1" && item.shellId === infeedShell.id);
      assert.equal(copies.length, 2);
      const added = copies.find((item) => item.id !== infeedItems[0]?.id);
      assert.equal(added?.unitCost, 10);
      assert.equal(added?.loadAmps, 5);
      const shop = dropped.muscles.find((muscle) => muscle.shellId === infeedShell.id && muscle.laborKey === "shop");
      assert.ok(shop?.entries.some((entry) => entry.itemId === added?.id && entry.hours === 1.5));
      const linesFinal = await db.query<{ n: number }>(`select count(*)::int as n from line_items`);
      assert.equal(Number(linesFinal.rows[0]?.n), 4);
      await reseatLoadedShells(q, { userId: "shop", projectId });
      const steady = await loadBuilderBoard(q, "shop", projectId);
      assert.equal(steady.items.length, dropped.items.length);
      assert.deepEqual(
        steady.shells.map((shell) => shell.name),
        dropped.shells.map((shell) => shell.name),
      );
    } finally {
      await db.close();
    }
  });
});

describe("shell add matches the estimate editor", () => {
  it("prices a part and an assembly the same way and files the line on the shell section", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { resolveAddedCatalogLine } = await import("./estimate-line-price.ts");
    const { addLineData, emptyMaterialDraft, materialAddPayload, reduceMaterialDraft } = await import("./material-draft.ts");
    const db = new PGlite();
    try {
      await db.exec(`
        create table parts (
          id serial primary key,
          user_id text not null,
          part_number text not null default '',
          description text not null default '',
          unit_cost double precision not null default 0,
          list_price double precision,
          labor_hours double precision not null default 0,
          is_assembly boolean not null default false,
          misc_applies boolean not null default true
        );
        create table assembly_members (
          id serial primary key,
          user_id text not null,
          assembly_id int not null,
          component_id int not null,
          qty double precision not null default 1,
          customer_supplied boolean not null default false
        );
        create table hour_types (
          id serial primary key,
          company_id text not null,
          code text not null,
          source_column text not null default ''
        );
        create table part_hours (
          id serial primary key,
          part_id int not null,
          hour_type_id int not null,
          company_id text not null,
          hours double precision
        );
        create table estimate_sections (
          id serial primary key,
          user_id text not null,
          project_id int not null,
          name text not null
        );
        create table line_items (
          id serial primary key,
          user_id text not null,
          project_id int not null,
          section text not null,
          part_number text not null default '',
          description text not null,
          qty double precision not null,
          unit text not null,
          unit_cost double precision not null,
          sort_order int not null,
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
          misc_base double precision
        );
        insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours)
          values ('shop', 'CH-1', 'Contact', 8, 8, 0.25);
        insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours, is_assembly)
          values ('shop', 'KT-1', 'Panel kit', 0, 0, 1.5, true);
        insert into parts (user_id, part_number, description, unit_cost, list_price, labor_hours)
          values ('shop', 'GM-1', 'Gear motor', 120, 120, 2);
        insert into assembly_members (user_id, assembly_id, component_id, qty)
          select 'shop', kit.id, child.id, 2
            from parts kit, parts child
           where kit.part_number = 'KT-1' and child.part_number = 'CH-1';
        insert into estimate_sections (user_id, project_id, name) values ('shop', 1, 'Infeed');
      `);
      const section = await db.query<{ id: number }>(`select id from estimate_sections where name = 'Infeed'`);
      const shellSectionId = Number(section.rows[0]?.id);
      const q = async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows as never[];
      const price = (partNumber: string, description: string, unitCost: number) =>
        resolveAddedCatalogLine(q, {
          shopId: "shop",
          section: "Material",
          partNumber,
          description,
          unitCost,
          priceList: "Part price",
          priceFrom: "sent",
          sentHours: {},
          editedHours: [],
        });
      const editorKit = await price("KT-1", "Panel kit", 0);
      const shellKit = await price("KT-1", "Panel kit", 0);
      assert.deepEqual(shellKit, editorKit);
      assert.equal(shellKit.unitCost, 16);
      assert.equal(shellKit.hours.shopHours, 1.5);
      assert.equal(shellKit.priceList, "Part price");
      const editorPart = await price("GM-1", "Gear motor", 120);
      const shellPart = await price("GM-1", "Gear motor", 120);
      assert.deepEqual(shellPart, editorPart);
      assert.equal(shellPart.unitCost, 120);
      assert.equal(shellPart.hours.shopHours, 2);

      const payload = materialAddPayload(
        reduceMaterialDraft(emptyMaterialDraft(), {
          type: "pick",
          item: {
            id: 1,
            partNumber: "KT-1",
            description: "Panel kit",
            uom: "ea",
            unit: "ea",
            unitCost: 0,
            estimateCost: 0,
            isAssembly: true,
            priceList: "Part price",
            shopHours: shellKit.hours.shopHours,
          },
        }),
      );
      payload.qty = 2;
      const editorRequest = addLineData({ ref: "draft", section: "Material", estimateSectionId: 9, payload });
      const shellRequest = addLineData({ ref: "draft", section: "Material", estimateSectionId: shellSectionId, payload });
      const { estimateSectionId: editorSection, ...editorRest } = editorRequest;
      const { estimateSectionId: shellSection, ...shellRest } = shellRequest;
      assert.deepEqual(shellRest, editorRest);
      assert.equal(editorSection, 9);
      assert.equal(shellSection, shellSectionId);

      const insert = async (priced: typeof shellKit, partNumber: string, sectionId: number, sort: number) => {
        await db.query(
          `insert into line_items (
             user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
             estimate_section_id, price_list, eng_hours, eng_ot_hours, shop_hours, su_db_hours,
             su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours, misc_applies, misc_base
           ) values (
             'shop', 1, 'Material', $1, $2, 2, 'ea', $3, $4,
             $5, $6, $7, $8, $9, $10,
             $11, $12, $13, $14, $15, $16
           )`,
          [
            partNumber,
            priced.description,
            priced.unitCost,
            sort,
            sectionId,
            priced.priceList,
            priced.hours.engHours,
            priced.hours.engOtHours,
            priced.hours.shopHours,
            priced.hours.suDbHours,
            priced.hours.suDbOtHours,
            priced.hours.sbHours,
            priced.hours.sbOtHours,
            priced.hours.shopWireHours,
            priced.miscApplies,
            priced.miscBase,
          ],
        );
      };
      await insert(editorKit, "KT-1", 9, 0);
      await insert(shellKit, "KT-1", shellSectionId, 1);
      const rows = await db.query<Record<string, unknown>>(
        `select section, part_number, description, qty, unit, unit_cost, price_list,
                eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours,
                misc_applies, misc_base, estimate_section_id
           from line_items order by sort_order`,
      );
      const editorRow = rows.rows[0];
      const shellRow = rows.rows[1];
      assert.ok(editorRow && shellRow);
      assert.equal(Number(shellRow.estimate_section_id), shellSectionId);
      assert.notEqual(Number(shellRow.estimate_section_id), Number(editorRow.estimate_section_id));
      const { estimate_section_id: _editorSection, ...editorStored } = editorRow;
      const { estimate_section_id: _shellSection, ...shellStored } = shellRow;
      assert.deepEqual(shellStored, editorStored);

      const shown = shellLaborFromAddedPart({
        catalogId: shellKit.partId,
        partNumber: "KT-1",
        description: shellKit.description,
        qty: 2,
        unit: "ea",
        unitCost: shellKit.unitCost,
        hours: shellKit.hours,
      });
      const groups = groupShellLabor([shown]);
      assert.equal(groups[0]?.laborKey, "shop");
      assert.equal(groups[0]?.rows[0]?.hours, 3);
      assert.equal(groups[0]?.totalHours, 3);
      assert.equal(groups[0]?.rows[0]?.count, 1);
    } finally {
      await db.close();
    }
  });

  it("keeps an added line in the shell after close and reopen, once", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { adoptShellEstimateLine } = await import("./estimate-builder-hierarchy.ts");
    const db = new PGlite();
    try {
      await db.exec(`
        create table parts (
          id serial primary key,
          user_id text not null,
          part_number text not null default '',
          description text not null default '',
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
          bid_state text
        );
        create table line_items (
          id serial primary key,
          user_id text not null,
          project_id int not null,
          section text not null default 'Material',
          part_number text not null default '',
          description text not null default '',
          qty double precision not null default 1,
          unit text not null default 'ea',
          unit_cost double precision not null default 0,
          sort_order int not null default 0,
          estimate_section_id int,
          eng_hours double precision not null default 0,
          eng_ot_hours double precision not null default 0,
          shop_hours double precision not null default 0,
          su_db_hours double precision not null default 0,
          su_db_ot_hours double precision not null default 0,
          sb_hours double precision not null default 0,
          sb_ot_hours double precision not null default 0,
          shop_wire_hours double precision not null default 0,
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
        insert into projects (user_id, number, name) values ('shop', 'draft-copy', 'Panel build');
        insert into parts (user_id, part_number, description, unit_cost) values
          ('shop', 'GM-1', 'Gear motor', 120),
          ('shop', 'PE-9', 'Photo eye', 18),
          ('shop', 'OT-1', 'Other part', 4);
      `);
      const apply = [
        readFileSync(join(root, "migrations/0228_estimate_builder.sql"), "utf8"),
        readFileSync(join(root, "migrations/0229_estimate_builder_qty.sql"), "utf8"),
        readFileSync(join(root, "migrations/0230_estimate_builder_shells.sql"), "utf8"),
      ].join("\n");
      await db.exec(`begin;\n${apply}\ncommit;`);
      const projectId = Number((await db.query<{ id: number }>(`select id from projects`)).rows[0]?.id);
      const section = await db.query<{ id: number }>(
        `insert into estimate_sections (user_id, project_id, name, sort_order) values ('shop', $1, 'Infeed', 0) returning id`,
        [projectId],
      );
      const otherSection = await db.query<{ id: number }>(
        `insert into estimate_sections (user_id, project_id, name, sort_order) values ('shop', $1, 'Discharge', 1) returning id`,
        [projectId],
      );
      const sectionId = Number(section.rows[0]?.id);
      const zone = await db.query<{ id: number }>(
        `insert into estimate_builder_zones (user_id, project_id, system_id, name)
         values ('shop', $1, null, 'Zone 1') returning id`,
        [projectId],
      ).catch(async () => {
        const area = await db.query<{ id: number }>(
          `insert into estimate_builder_areas (user_id, project_id, name) values ('shop', $1, 'Area 1') returning id`,
          [projectId],
        );
        const system = await db.query<{ id: number }>(
          `insert into estimate_builder_systems (user_id, project_id, area_id, name) values ('shop', $1, $2, 'System 1') returning id`,
          [projectId, Number(area.rows[0]?.id)],
        );
        return db.query<{ id: number }>(
          `insert into estimate_builder_zones (user_id, project_id, system_id, name) values ('shop', $1, $2, 'Zone 1') returning id`,
          [projectId, Number(system.rows[0]?.id)],
        );
      });
      const shell = await db.query<{ id: number }>(
        `insert into estimate_builder_shells (user_id, project_id, zone_id, section_id, name, shell_type)
         values ('shop', $1, $2, $3, 'Infeed', 'general') returning id`,
        [projectId, Number(zone.rows[0]?.id), sectionId],
      );
      const shellId = Number(shell.rows[0]?.id);
      const gear = await db.query<{ id: number }>(
        `insert into estimate_builder_items (user_id, project_id, shell_id, part_number, name, unit, unit_cost, qty, belongs_to)
         values ('shop', $1, $2, 'GM-1', 'Gear motor', 'ea', 120, 1, 'Infeed') returning id`,
        [projectId, shellId],
      );
      await db.query(
        `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, shop_hours, builder_item_id)
         values ('shop', $1, 'Material', 'GM-1', 'Gear motor', 1, 'ea', 120, 0, $2, 1, $3)`,
        [projectId, sectionId, Number(gear.rows[0]?.id)],
      );
      await db.query(
        `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, eng_hours)
         values ('shop', $1, 'Material', 'OT-1', 'Other part', 4, 'ea', 4, 1, $2, 9)`,
        [projectId, Number(otherSection.rows[0]?.id)],
      );
      const added = await db.query<{ id: number }>(
        `insert into line_items (
           user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, eng_hours, shop_hours
         ) values ('shop', $1, 'Material', 'PE-9', 'Photo eye', 3, 'ea', 18, 2, $2, 1.5, 2)
         returning id`,
        [projectId, sectionId],
      );
      const lineId = Number(added.rows[0]?.id);
      const beforeOther = await db.query(`select * from line_items where part_number = 'OT-1'`);
      const q = async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows as never[];
      const open = async () => {
        const itemRows = await db.query<{
          id: number;
          shell_id: number;
          part_id: number | null;
          part_number: string;
          name: string;
          qty: number;
          unit: string;
          unit_cost: number;
        }>(
          `select id, shell_id, part_id, part_number, name, qty, unit, unit_cost
             from estimate_builder_items where shell_id = $1 order by id`,
          [shellId],
        );
        const muscleRows = await db.query<{ id: number; labor_key: string; label: string }>(
          `select id, labor_key, label from estimate_builder_muscles where shell_id = $1 order by id`,
          [shellId],
        );
        const entryRows = muscleRows.rows.length
          ? await db.query<{ muscle_id: number; item_id: number; source: string; hours: number; label: string }>(
              `select muscle_id, item_id, source, hours, label
                 from estimate_builder_muscle_entries
                where muscle_id = any($1::int[])
                order by id`,
              [muscleRows.rows.map((row) => Number(row.id))],
            )
          : { rows: [] as { muscle_id: number; item_id: number; source: string; hours: number; label: string }[] };
        return shellWorkingLines(
          shellId,
          itemRows.rows.map((row) => ({
            id: Number(row.id),
            shellId: Number(row.shell_id),
            partId: row.part_id == null ? null : Number(row.part_id),
            partNumber: row.part_number,
            name: row.name,
            qty: Number(row.qty),
            unit: row.unit,
            unitCost: Number(row.unit_cost),
          })),
          muscleRows.rows.map((muscle) => ({
            shellId,
            laborKey: muscle.labor_key,
            label: muscle.label,
            entries: entryRows.rows
              .filter((entry) => Number(entry.muscle_id) === Number(muscle.id))
              .map((entry) => ({
                itemId: Number(entry.item_id),
                source: entry.source === "standalone" ? ("standalone" as const) : ("bucket" as const),
                hours: Number(entry.hours),
                label: entry.label,
              })),
          })),
        );
      };

      await adoptShellEstimateLine(q, {
        userId: "shop",
        catalogUserId: "shop",
        projectId,
        shellId,
        lineId,
      });
      const reopened = await open();
      const eyes = reopened.filter((line) => line.partNumber === "PE-9");
      assert.equal(eyes.length, 1);
      assert.equal(eyes[0]?.qty, 3);
      assert.equal(eyes[0]?.description, "Photo eye");
      assert.equal(eyes[0]?.labor.find((entry) => entry.laborKey === "eng")?.hours, 4.5);
      assert.equal(eyes[0]?.labor.find((entry) => entry.laborKey === "shop")?.hours, 6);
      assert.equal(reopened.filter((line) => line.partNumber === "GM-1").length, 1);
      const groups = groupShellLabor(reopened);
      assert.equal(groups.find((group) => group.laborKey === "eng")?.rows.find((row) => row.partNumber === "PE-9")?.count, 1);

      await adoptShellEstimateLine(q, {
        userId: "shop",
        catalogUserId: "shop",
        projectId,
        shellId,
        lineId,
      });
      const again = await open();
      assert.equal(again.filter((line) => line.partNumber === "PE-9").length, 1);
      assert.equal(again.filter((line) => line.partNumber === "GM-1").length, 1);
      const copies = await db.query<{ n: number }>(
        `select count(*)::int as n from line_items where part_number = 'PE-9'`,
      );
      assert.equal(Number(copies.rows[0]?.n), 1);
      const linked = await db.query<{ builder_item_id: number | null }>(
        `select builder_item_id from line_items where id = $1`,
        [lineId],
      );
      assert.ok(linked.rows[0]?.builder_item_id != null);
      const afterOther = await db.query(`select * from line_items where part_number = 'OT-1'`);
      assert.deepEqual(afterOther.rows, beforeOther.rows);
    } finally {
      await db.close();
    }
  });
});
