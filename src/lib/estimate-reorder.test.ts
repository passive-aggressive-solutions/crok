/**
 * Reorder changes sort positions only. Unlock all stays on one estimate version.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { groupShellLabor, type ShellWorkingLine } from "./estimate-builder-shell.ts";
import {
  dropIndex,
  moveBy,
  moveContiguous,
  planLineReorder,
  planSectionReorder,
  reorderSubset,
  shellsFollowSectionOrder,
  sortShellLinesByEstimate,
  STALE_ORDER_MESSAGE,
} from "./estimate-reorder.ts";
import { applyLineReorder, applySectionLocks, applySectionReorder } from "./estimate-reorder-db.ts";
import { computeTotals } from "./totals.ts";
import type { LineItem } from "./types.ts";

const root = join(import.meta.dirname, "..", "..");

function line(partial: Partial<LineItem> & Pick<LineItem, "id" | "qty" | "unitCost" | "sortOrder">): LineItem {
  return {
    projectId: 1,
    section: "Material",
    partNumber: "PN",
    description: "Gear",
    unit: "ea",
    estimateSectionId: 1,
    engHours: 1.5,
    shopHours: 2,
    ...partial,
  };
}

const priced = {
  overheadPct: 0.1,
  profitPct: 0.05,
  taxPct: 0.0825,
  taxExempt: false,
  businessPct: 0,
  businessTabs: [] as string[],
  laborBasis: "hours" as const,
  laborProfitPct: 0,
  materialProfitPct: 0,
  hourRates: { eng: 40, shop: 30, field: 0 },
  hourAdjustments: { eng: 0, shop: 0, field: 0 },
  businessFromSections: false,
  overheadMode: "rate" as const,
  profitMode: "rate" as const,
  businessMode: "rate" as const,
  sections: [] as [],
};

describe("estimate reorder", () => {
  it("moves a row with the pointer or the arrow keys", () => {
    assert.deepEqual(dropIndex([1, 2, 3], 1, 2, "after"), [2, 1, 3]);
    assert.deepEqual(dropIndex([1, 2, 3], 3, 2, "before"), [1, 3, 2]);
    assert.equal(dropIndex([1, 2, 3], 2, 2, "before"), null);
    assert.deepEqual(moveBy([1, 2, 3], 2, -1), [2, 1, 3]);
    assert.deepEqual(moveContiguous([1, 2, 3, 4], [2, 3], 4, "after"), [1, 4, 2, 3]);
    assert.equal(moveContiguous([1, 2, 3], [1, 2], 2, "before"), null);
    assert.equal(moveBy([1, 2, 3], 1, -1), null);
    assert.deepEqual(reorderSubset([1, 2, 3, 4], [4, 2]), [1, 4, 3, 2]);
  });

  it("refuses a stale list and a locked section, and leaves money off the plan", () => {
    const sections = [
      { id: 1, locked: true },
      { id: 2, locked: false },
      { id: 3, locked: false },
    ];
    assert.equal(planSectionReorder(sections, [1, 2], [2, 1, 3]).ok, false);
    const locked = planSectionReorder(sections, [1, 2, 3], [2, 1, 3]);
    assert.equal(locked.ok, false);
    if (!locked.ok) assert.equal(locked.error, "That section is locked.");
    const moved = planSectionReorder(sections, [1, 2, 3], [1, 3, 2]);
    assert.equal(moved.ok, true);
    if (moved.ok) {
      assert.deepEqual(moved.updates.map((row) => row.id), [1, 3, 2]);
      assert.deepEqual(Object.keys(moved.updates[0] ?? {}).sort(), ["id", "sortOrder"]);
    }
    const stale = planLineReorder([4, 5], [5, 4], [4, 5]);
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.error, STALE_ORDER_MESSAGE);
  });

  it("keeps shell rows on the estimate line order and shells on the section order", () => {
    const sorted = sortShellLinesByEstimate(
      [
        { itemId: 9, name: "later" },
        { itemId: 3, name: "sooner" },
        { itemId: null, name: "draft" },
      ],
      [
        { builderItemId: 3, sortOrder: 1 },
        { builderItemId: 9, sortOrder: 4 },
      ],
    );
    assert.deepEqual(sorted.map((row) => row.name), ["sooner", "later", "draft"]);
    assert.deepEqual(
      shellsFollowSectionOrder(
        [
          { id: 2, sortOrder: 0 },
          { id: 1, sortOrder: 1 },
        ],
        [
          { id: 10, sectionId: 1, sortOrder: 0 },
          { id: 11, sectionId: 2, sortOrder: 1 },
          { id: 12, sectionId: null, sortOrder: 3 },
        ],
      ),
      [
        { id: 10, sortOrder: 1 },
        { id: 11, sortOrder: 0 },
      ],
    );
    const lines: ShellWorkingLine[] = [
      {
        itemId: 1,
        partNumber: "A",
        description: "Second",
        qty: 1,
        unit: "ea",
        unitCost: 1,
        kind: "part",
        labor: [{ laborKey: "eng", label: "EN", source: "bucket", hours: 1 }],
      },
      {
        itemId: 2,
        partNumber: "B",
        description: "First",
        qty: 1,
        unit: "ea",
        unitCost: 1,
        kind: "part",
        labor: [{ laborKey: "eng", label: "EN", source: "bucket", hours: 9 }],
      },
    ];
    const saved = groupShellLabor(lines, { lineOrder: "saved" });
    assert.deepEqual(saved[0]?.lines.map((row) => row.itemId), [1, 2]);
  });

  it("leaves totals, quantities, hours, and prices unchanged after a reorder", () => {
    const before = [
      line({ id: 1, qty: 2, unitCost: 40, sortOrder: 0, description: "Motor", engHours: 1.5, shopHours: 2 }),
      line({ id: 2, qty: 3, unitCost: 10, sortOrder: 1, section: "Labor", description: "Startup", engHours: 4, shopHours: 0 }),
    ];
    const plan = planLineReorder([1, 2], [1, 2], [2, 1]);
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const after = before.map((row) => {
      const update = plan.updates.find((item) => item.id === row.id);
      return update ? { ...row, sortOrder: update.sortOrder } : row;
    });
    for (const row of before) {
      const next = after.find((item) => item.id === row.id);
      assert.equal(next?.qty, row.qty);
      assert.equal(next?.unitCost, row.unitCost);
      assert.equal(next?.engHours, row.engHours);
      assert.equal(next?.shopHours, row.shopHours);
    }
    assert.deepEqual(computeTotals(priced, after, []), computeTotals(priced, before, []));
    assert.notDeepEqual(after.map((row) => row.id), before.map((row) => row.sortOrder));
    assert.deepEqual(
      [...after].sort((a, b) => a.sortOrder - b.sortOrder).map((row) => row.id),
      [2, 1],
    );
  });
});

describe("estimate reorder is one version", () => {
  it("unlocks only the open estimate and leaves the other version locked", async () => {
    const dbFile = readFileSync(join(import.meta.dirname, "estimate-reorder-db.ts"), "utf8");
    const unlock = dbFile.slice(dbFile.indexOf("export async function applySectionLocks"));
    assert.match(unlock, /where project_id = \$1 and user_id = \$3/);
    assert.doesNotMatch(unlock, /revised_from/);
    const sections = readFileSync(join(import.meta.dirname, "estimate-sections.ts"), "utf8");
    const lockAll = sections.slice(sections.indexOf("export const setAllSectionLocks"), sections.indexOf("export const removeEstimateSection"));
    assert.match(lockAll, /jobEditMiddleware/);
    assert.ok(lockAll.indexOf("openDraft(") < lockAll.indexOf("applySectionLocks("));
    assert.match(lockAll, /projectId: job\.id/);
    assert.match(lockAll, /noteChange/);
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    assert.match(detail, /data-testid="unlock-all-sections"/);
    assert.match(detail, /data-testid="lock-all-sections"/);
    assert.match(detail, /canEdit && !locked && sections\.length > 0/);
    assert.match(detail, /ReorderGrip/);
    const pop = readFileSync(join(root, "src/components/estimate-builder-shell-popout.tsx"), "utf8");
    assert.match(pop, /reorderEstimateLines/);
    assert.match(pop, /lineOrder: "saved"/);

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        status text not null default 'estimate',
        bid_state text,
        revised_from int
      );
      create table estimate_sections (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        name text not null,
        sort_order int not null default 0,
        locked boolean not null default false
      );
      create table estimate_builder_shells (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        section_id int,
        sort_order int not null default 0,
        updated_at timestamptz
      );
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        estimate_section_id int,
        section text not null default 'Material',
        description text not null default '',
        qty double precision not null default 0,
        unit text not null default 'ea',
        unit_cost double precision not null default 0,
        eng_hours double precision not null default 0,
        shop_hours double precision not null default 0,
        sort_order int not null default 0
      );
      create table estimate_revisions (
        id serial primary key,
        project_id int not null,
        rev int not null,
        snapshot text not null
      );
      insert into projects (user_id, number, revised_from) values
        ('shop', 'E-1', null),
        ('shop', 'E-2', 1);
      insert into estimate_sections (user_id, project_id, name, sort_order, locked) values
        ('shop', 1, 'Panel', 0, true),
        ('shop', 1, 'Feeders', 1, true),
        ('shop', 2, 'Panel', 0, true),
        ('shop', 2, 'Feeders', 1, true);
      insert into estimate_builder_shells (user_id, project_id, section_id, sort_order) values
        ('shop', 2, 3, 0),
        ('shop', 2, 4, 1);
      insert into line_items (user_id, project_id, estimate_section_id, section, description, qty, unit_cost, eng_hours, shop_hours, sort_order) values
        ('shop', 2, 3, 'Material', 'Motor', 2, 40, 1.5, 2, 0),
        ('shop', 2, 3, 'Labor', 'Startup', 3, 10, 4, 0, 1),
        ('shop', 1, 1, 'Material', 'Motor', 2, 40, 1.5, 2, 0);
      insert into estimate_revisions (project_id, rev, snapshot) values
        (1, 1, '{"items":[{"qty":2,"unitCost":40}]}');
    `);
    const q = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    await db.transaction(async (tx) => {
      const txq = {
        query: async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows,
      };
      await applySectionLocks(txq, { projectId: 2, userId: "shop", locked: false });
    });
    const locks = (
      await db.query<{ project_id: number; name: string; locked: boolean }>(
        `select project_id, name, locked from estimate_sections order by project_id, sort_order, id`,
      )
    ).rows;
    assert.deepEqual(
      locks.filter((row) => Number(row.project_id) === 1).map((row) => row.locked),
      [true, true],
    );
    assert.deepEqual(
      locks.filter((row) => Number(row.project_id) === 2).map((row) => row.locked),
      [false, false],
    );
    const snap = (await db.query<{ snapshot: string }>(`select snapshot from estimate_revisions where project_id = 1`)).rows[0];
    assert.equal(snap?.snapshot, '{"items":[{"qty":2,"unitCost":40}]}');

    const before = (
      await db.query<{ id: number; qty: number; unit_cost: number; eng_hours: number; shop_hours: number; sort_order: number }>(
        `select id, qty, unit_cost, eng_hours, shop_hours, sort_order from line_items where project_id = 2 and estimate_section_id = 3 order by sort_order, id`,
      )
    ).rows;
    const beforeIds = before.map((row) => Number(row.id));
    const totalsBefore = computeTotals(
      priced,
      before.map((row) =>
        line({
          id: Number(row.id),
          qty: Number(row.qty),
          unitCost: Number(row.unit_cost),
          sortOrder: Number(row.sort_order),
          engHours: Number(row.eng_hours),
          shopHours: Number(row.shop_hours),
        }),
      ),
      [],
    );
    await db.transaction(async (tx) => {
      const txq = {
        query: async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows,
      };
      await applyLineReorder(txq, {
        projectId: 2,
        userId: "shop",
        sectionId: 3,
        expectedIds: beforeIds,
        ids: [...beforeIds].reverse(),
      });
    });
    const after = (
      await db.query<{ id: number; qty: number; unit_cost: number; eng_hours: number; shop_hours: number; sort_order: number; project_id: number }>(
        `select id, qty, unit_cost, eng_hours, shop_hours, sort_order, project_id from line_items order by project_id, sort_order, id`,
      )
    ).rows;
    const versionTwo = after.filter((row) => Number(row.project_id) === 2);
    const other = after.find((row) => Number(row.project_id) === 1);
    assert.equal(Number(other?.sort_order), 0);
    assert.equal(Number(other?.qty), 2);
    assert.deepEqual(versionTwo.map((row) => Number(row.id)), [...beforeIds].reverse());
    for (const row of before) {
      const next = versionTwo.find((item) => Number(item.id) === Number(row.id));
      assert.equal(Number(next?.qty), Number(row.qty));
      assert.equal(Number(next?.unit_cost), Number(row.unit_cost));
      assert.equal(Number(next?.eng_hours), Number(row.eng_hours));
      assert.equal(Number(next?.shop_hours), Number(row.shop_hours));
    }
    assert.deepEqual(
      computeTotals(
        priced,
        versionTwo.map((row) =>
          line({
            id: Number(row.id),
            qty: Number(row.qty),
            unitCost: Number(row.unit_cost),
            sortOrder: Number(row.sort_order),
            engHours: Number(row.eng_hours),
            shopHours: Number(row.shop_hours),
          }),
        ),
        [],
      ),
      totalsBefore,
    );
    await assert.rejects(
      () =>
        applyLineReorder(q, {
          projectId: 2,
          userId: "shop",
          sectionId: 3,
          expectedIds: beforeIds,
          ids: beforeIds,
        }),
      new RegExp(STALE_ORDER_MESSAGE.replace(/[.]/g, "\\.")),
    );
    const still = (
      await db.query<{ id: number; qty: number }>(
        `select id, qty from line_items where project_id = 2 and estimate_section_id = 3 order by sort_order, id`,
      )
    ).rows;
    assert.deepEqual(still.map((row) => Number(row.id)), [...beforeIds].reverse());
    assert.deepEqual(still.map((row) => Number(row.qty)), before.map((row) => Number(row.qty)).reverse());

    await db.transaction(async (tx) => {
      const txq = {
        query: async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows,
      };
      await applySectionReorder(txq, {
        projectId: 2,
        userId: "shop",
        expectedIds: [3, 4],
        ids: [4, 3],
      });
    });
    const sectionOrder = (
      await db.query<{ project_id: number; name: string; sort_order: number; locked: boolean }>(
        `select project_id, name, sort_order, locked from estimate_sections order by project_id, sort_order, id`,
      )
    ).rows;
    assert.deepEqual(
      sectionOrder.filter((row) => Number(row.project_id) === 1).map((row) => [row.name, row.locked]),
      [
        ["Panel", true],
        ["Feeders", true],
      ],
    );
    assert.deepEqual(
      sectionOrder.filter((row) => Number(row.project_id) === 2).map((row) => row.name),
      ["Feeders", "Panel"],
    );
    const shells = (
      await db.query<{ section_id: number; sort_order: number }>(
        `select section_id, sort_order from estimate_builder_shells where project_id = 2 order by sort_order, id`,
      )
    ).rows;
    assert.deepEqual(shells.map((row) => [Number(row.section_id), Number(row.sort_order)]), [
      [4, 0],
      [3, 1],
    ]);
    await db.close();
  });
});
