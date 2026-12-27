import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  DROP_ON_SHELL_MESSAGE,
  isSimpleBoard,
  layoutBoardFrames,
  partPlacePlan,
  simpleViewFrames,
  zoneForNewShell,
} from "./estimate-builder-shell.ts";
import { nextShellName } from "./estimate-builder-hierarchy.ts";

const root = join(import.meta.dirname, "..", "..");

describe("shell names", () => {
  it("counts up from Shell 1 and skips names already used", () => {
    assert.equal(nextShellName([]), "Shell 1");
    assert.equal(nextShellName(["Shell 1"]), "Shell 2");
    assert.equal(nextShellName(["Panel", "Infeed"]), "Shell 1");
    assert.equal(nextShellName(["shell 1", " SHELL 2 ", "Panel"]), "Shell 3");
    assert.equal(nextShellName(["Shell 2"]), "Shell 1");
  });
});

describe("simple view", () => {
  const one = { areas: [{}], systems: [{}], zones: [{}] };
  it("is on for exactly one area, one system, and one zone", () => {
    assert.equal(isSimpleBoard(one), true);
    assert.equal(isSimpleBoard({ ...one, areas: [{}, {}] }), false);
    assert.equal(isSimpleBoard({ ...one, systems: [{}, {}] }), false);
    assert.equal(isSimpleBoard({ ...one, zones: [{}, {}] }), false);
    assert.equal(isSimpleBoard({ areas: [], systems: [], zones: [] }), false);
  });

  it("draws only the shell tiles and keeps their places", () => {
    const boxes = layoutBoardFrames({
      areas: [{ id: 1, name: "Area 1", x: 24, y: 24 }],
      systems: [{ id: 1, name: "System 1", areaId: 1, x: 56, y: 72 }],
      zones: [{ id: 1, name: "Zone 1", systemId: 1, x: 80, y: 120 }],
      shells: [
        { id: 1, name: "Shell 1", zoneId: 1, x: 48, y: 48, sortOrder: 0 },
        { id: 2, name: "Shell 2", zoneId: 1, x: 48, y: 48, sortOrder: 1 },
      ],
      items: [],
      muscles: [],
    });
    assert.deepEqual(boxes.map((box) => box.kind).sort(), ["area", "shell", "shell", "system", "zone"]);
    const simple = simpleViewFrames(boxes);
    assert.deepEqual(simple.map((box) => box.id), ["shell-1", "shell-2"]);
    assert.ok(simple.every((box) => box.parentId === null));
    for (const box of simple) {
      const full = boxes.find((row) => row.id === box.id);
      assert.equal(box.x, full?.x);
      assert.equal(box.y, full?.y);
    }
  });

  it("comes back as soon as a second frame exists", () => {
    assert.equal(isSimpleBoard({ areas: [{}], systems: [{}], zones: [{}, {}] }), false);
  });
});

describe("part with no shell", () => {
  it("goes into the shell it landed on", () => {
    assert.equal(partPlacePlan({ shellId: 4, shellCount: 3 }), "place");
    assert.equal(partPlacePlan({ shellId: 4, shellCount: 1 }), "place");
  });
  it("makes the first shell when the board has none", () => {
    assert.equal(partPlacePlan({ shellId: null, shellCount: 0 }), "new-shell");
    assert.equal(partPlacePlan({ shellId: 0, shellCount: 0 }), "new-shell");
  });
  it("keeps the pick-a-shell message when shells exist but none is chosen", () => {
    assert.equal(partPlacePlan({ shellId: null, shellCount: 2 }), "pick-shell");
    assert.equal(DROP_ON_SHELL_MESSAGE, "Drop the part on a shell.");
  });
});

describe("zone for a new shell", () => {
  const board = {
    systems: [
      { id: 1, areaId: 1 },
      { id: 2, areaId: 2 },
    ],
    zones: [
      { id: 10, systemId: 1 },
      { id: 11, systemId: 2 },
    ],
    shells: [{ id: 5, zoneId: 11 }],
  };
  it("follows the selected frame", () => {
    assert.equal(zoneForNewShell(board, "shell-5"), 11);
    assert.equal(zoneForNewShell(board, "zone-10"), 10);
    assert.equal(zoneForNewShell(board, "system-2"), 11);
    assert.equal(zoneForNewShell(board, "area-1"), 10);
  });
  it("lets the server pick when nothing useful is selected", () => {
    assert.equal(zoneForNewShell(board, null), null);
    assert.equal(zoneForNewShell(board, "muscle-3"), null);
    assert.equal(zoneForNewShell(board, "area-9"), null);
  });
});

describe("builder screen wiring", () => {
  const screen = readFileSync(join(root, "src/components/estimate-builder.tsx"), "utf8");
  const canvas = readFileSync(join(root, "src/components/estimate-builder-canvas.tsx"), "utf8");
  const server = readFileSync(join(root, "src/lib/estimate-builder.ts"), "utf8");

  it("has Add shell in the top bar, only when the builder is editable", () => {
    const at = screen.indexOf("Add shell");
    assert.ok(at > 0);
    assert.match(screen.slice(Math.max(0, at - 400), at), /\{editable \? \(/);
    assert.ok(screen.indexOf("Add shell") < screen.indexOf("Add area"));
  });

  it("offers Add system on an area and Add zone on a system", () => {
    assert.match(screen, /kind: kind === "area" \? "system" : "zone", parentId: row\.id/);
    assert.match(screen, /editable && kind !== "zone"/);
  });

  it("passes a drop on empty canvas up instead of ignoring it", () => {
    assert.doesNotMatch(canvas, /if \(shellId == null\) return;\s*\n\s*onDropPart/);
  });

  it("keeps the new server calls behind the edit check", () => {
    for (const name of ["createBuilderShell", "placeBuilderItem"]) {
      const start = server.indexOf(`export const ${name}`);
      const next = server.indexOf("export const ", start + 10);
      const body = server.slice(start, next === -1 ? undefined : next);
      assert.match(body, /estimateEditMiddleware/);
      assert.match(body, /assertWritable\(context\.estimateCanEdit/);
    }
  });
});

describe("create a shell on a bare estimate", () => {
  async function setup() {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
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
      insert into projects (user_id, number, name, bid_state) values ('shop', 'small-job', 'One push button', 'draft');
      insert into parts (user_id, part_number, description, unit_cost, labor_hours) values ('shop', 'PB-1', 'Push button', 12, 0.5);
    `);
    const apply = [
      readFileSync(join(root, "migrations/0228_estimate_builder.sql"), "utf8"),
      readFileSync(join(root, "migrations/0229_estimate_builder_qty.sql"), "utf8"),
      readFileSync(join(root, "migrations/0230_estimate_builder_shells.sql"), "utf8"),
    ].join("\n");
    await db.exec(`begin;\n${apply}\ncommit;`);
    const projectId = Number((await db.query<{ id: number }>(`select id from projects`)).rows[0]?.id);
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query(text, params)).rows as T[];
    const count = async (table: string) =>
      Number((await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]?.n);
    return { db, q, projectId, count };
  }

  it("makes Area 1, System 1, Zone 1, and Shell 1, then reuses them", async () => {
    const { createBuilderShell } = await import("./estimate-builder-hierarchy.ts");
    const { loadBuilderBoard } = await import("./estimate-builder-db.ts");
    const { db, q, projectId, count } = await setup();
    try {
      const first = await createBuilderShell(q, { userId: "shop", projectId });
      const second = await createBuilderShell(q, { userId: "shop", projectId });
      assert.notEqual(first, second);
      assert.equal(await count("estimate_builder_areas"), 1);
      assert.equal(await count("estimate_builder_systems"), 1);
      assert.equal(await count("estimate_builder_zones"), 1);
      const board = await loadBuilderBoard(q, "shop", projectId);
      assert.deepEqual(board.areas.map((row) => row.name), ["Area 1"]);
      assert.deepEqual(board.systems.map((row) => row.name), ["System 1"]);
      assert.deepEqual(board.zones.map((row) => row.name), ["Zone 1"]);
      assert.deepEqual(board.shells.map((row) => row.name), ["Shell 1", "Shell 2"]);
      assert.equal(isSimpleBoard(board), true);
      assert.ok(board.shells.every((shell) => shell.zoneId === board.zones[0]?.id));
    } finally {
      await db.close();
    }
  });

  it("reuses an area or system that is already there and only makes what is missing", async () => {
    const { createBuilderShell, createBuilderContainer } = await import("./estimate-builder-hierarchy.ts");
    const { db, q, projectId, count } = await setup();
    try {
      await createBuilderContainer(q, { userId: "shop", projectId, kind: "area", name: "Plant" });
      await createBuilderShell(q, { userId: "shop", projectId });
      assert.equal(await count("estimate_builder_areas"), 1);
      assert.equal(await count("estimate_builder_systems"), 1);
      assert.equal(await count("estimate_builder_zones"), 1);
      const area = await db.query<{ name: string }>(`select name from estimate_builder_areas`);
      assert.equal(area.rows[0]?.name, "Plant");
    } finally {
      await db.close();
    }
  });

  it("puts the shell in the asked zone, and refuses a zone from elsewhere", async () => {
    const { createBuilderShell, createBuilderContainer } = await import("./estimate-builder-hierarchy.ts");
    const { db, q, projectId } = await setup();
    try {
      await createBuilderShell(q, { userId: "shop", projectId });
      const system = Number((await db.query<{ id: number }>(`select id from estimate_builder_systems`)).rows[0]?.id);
      await createBuilderContainer(q, { userId: "shop", projectId, kind: "zone", parentId: system });
      const zones = (await db.query<{ id: number; name: string }>(`select id, name from estimate_builder_zones order by id`)).rows;
      assert.equal(zones.length, 2);
      const into = await createBuilderShell(q, { userId: "shop", projectId, zoneId: Number(zones[1]?.id) });
      const row = await db.query<{ zone_id: number }>(`select zone_id from estimate_builder_shells where id = $1`, [into]);
      assert.equal(Number(row.rows[0]?.zone_id), Number(zones[1]?.id));
      await assert.rejects(createBuilderShell(q, { userId: "shop", projectId, zoneId: 99999 }), /not on this estimate/);
      await assert.rejects(createBuilderShell(q, { userId: "other", projectId, zoneId: Number(zones[0]?.id) }), /not on this estimate/);
    } finally {
      await db.close();
    }
  });

  it("skips a name an estimate section already uses", async () => {
    const { createBuilderShell } = await import("./estimate-builder-hierarchy.ts");
    const { db, q, projectId } = await setup();
    try {
      await db.query(`insert into estimate_sections (user_id, project_id, name) values ('shop', $1, 'Shell 1')`, [projectId]);
      const id = await createBuilderShell(q, { userId: "shop", projectId });
      const row = await db.query<{ name: string }>(`select name from estimate_builder_shells where id = $1`, [id]);
      assert.equal(row.rows[0]?.name, "Shell 2");
    } finally {
      await db.close();
    }
  });

  it("puts a part in a brand new shell and saves it to the estimate as that shell's section", async () => {
    const { createBuilderShell } = await import("./estimate-builder-hierarchy.ts");
    const { applyBuilderSave, loadBuilderBoard, loadSaveSnapshot, placeFromPart } = await import("./estimate-builder-db.ts");
    const { db, q, projectId, count } = await setup();
    try {
      const part = Number((await db.query<{ id: number }>(`select id from parts where part_number = 'PB-1'`)).rows[0]?.id);
      const shellId = await createBuilderShell(q, { userId: "shop", projectId });
      await placeFromPart(q, { userId: "shop", catalogUserId: "shop", projectId, partId: part, x: 10, y: 10, shellId });
      const board = await loadBuilderBoard(q, "shop", projectId);
      assert.equal(board.items.length, 1);
      assert.equal(board.items[0]?.shellId, shellId);
      assert.equal(board.items[0]?.belongsTo, "Shell 1");
      assert.equal(board.items[0]?.unitCost, 12);
      assert.equal(await count("line_items"), 0);
      const snapshot = await loadSaveSnapshot(q, "shop", projectId);
      const saved = await applyBuilderSave(q, { userId: "shop", projectId, ...snapshot });
      assert.equal(saved.written, 1);
      assert.deepEqual(saved.createdSections, ["Shell 1"]);
      const lines = await db.query<{ section: string; part_number: string }>(`select section, part_number from line_items`);
      assert.deepEqual(lines.rows, [{ section: "Shell 1", part_number: "PB-1" }]);
    } finally {
      await db.close();
    }
  });
});
