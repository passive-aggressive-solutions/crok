import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ESTIMATE_READ_ONLY_MESSAGE, resolveEstimateScope } from "./estimate-scope-core.ts";
import { insertEstimateSections } from "./estimate-sections-db.ts";

const SAMPLE = [
  "BPC-P10   ",
  "BFC-P6\t",
  "Demo VL B-107",
  "VL B107  ",
  "PNL-B107",
  "Demo Deskid 302",
  "Demo Scissors Lift",
  "Demo Hydraulic Lift",
  "VL-Fork - 302\t  ",
  "PRB302 Deskid-302",
  "Scissor Arm Lift with PRB",
  "PNL-Deskid-302",
  "STDBY-01",
  "SHOP-SETUP",
  "Alternates",
];

const EXPECTED = [
  "BPC-P10",
  "BFC-P6",
  "Demo VL B-107",
  "VL B107",
  "PNL-B107",
  "Demo Deskid 302",
  "Demo Scissors Lift",
  "Demo Hydraulic Lift",
  "VL-Fork - 302",
  "PRB302 Deskid-302",
  "Scissor Arm Lift with PRB",
  "PNL-Deskid-302",
  "STDBY-01",
  "SHOP-SETUP",
  "Alternates",
];

type Row = { name: string; sort_order: number; is_default: boolean; user_id: string };

describe("bulk section create", () => {
  it("denies a view-only person before any write, and the server function uses the edit gate", () => {
    assert.throws(
      () => resolveEstimateScope({ userId: "rita", shopId: "shop", level: "view", isOwner: false, isDeveloper: false }, "edit"),
      { message: ESTIMATE_READ_ONLY_MESSAGE },
    );
    const src = readFileSync(join(import.meta.dirname, "estimate-sections.ts"), "utf8");
    const body = src.slice(src.indexOf("export const addEstimateSections"));
    assert.match(body, /jobEditMiddleware/);
    assert.match(body, /ESTIMATE_READ_ONLY_MESSAGE/);
    assert.match(body, /openDraft\(/);
    assert.match(body, /inSectionTransaction/);
    assert.match(body, /for update/);
    assert.match(body, /listEstimateSections/);
    assert.match(body, /insertEstimateSections/);
    assert.match(body, /z\.array\(z\.string\(\)\)/);
    assert.ok(body.indexOf("openDraft(") < body.indexOf("insertEstimateSections"));
    assert.ok(body.indexOf("for update") < body.indexOf("insertEstimateSections"));
    assert.doesNotMatch(body, /data\.sort|data\.indexes|data\.order|sortOrder:/);
  });

  it("creates the sample in one transaction, appends after existing tabs, and rolls back on failure", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        status text not null default 'estimate'
      );
      insert into projects (user_id, number) values ('shop', '000001-2026'), ('shop', '000002-2026');
      create table estimate_sections (
        id serial primary key,
        user_id text not null,
        project_id int not null references projects(id),
        name text not null,
        sort_order int not null default 0,
        is_default boolean not null default false
      );
      create unique index estimate_sections_project_name_idx
        on estimate_sections (project_id, lower(btrim(name)));
    `);
    const q = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const listed = async (projectId: number) =>
      (await db.query<Row>(
        `select name, sort_order, is_default, user_id from estimate_sections where project_id = $1 order by sort_order, id`,
        [projectId],
      )).rows;

    await db.exec(`
      insert into estimate_sections (user_id, project_id, name, sort_order, is_default) values
        ('shop', 1, 'Labor', 0, true),
        ('shop', 1, 'Material', 5, false);
    `);

    let calls = 0;
    await assert.rejects(
      () =>
        insertEstimateSections(
          {
            query: async () => {
              calls += 1;
              return [];
            },
          },
          { canEdit: false, userId: "shop", projectId: 1, existing: [], names: ["Nope"] },
        ),
      { message: ESTIMATE_READ_ONLY_MESSAGE },
    );
    assert.equal(calls, 0);
    assert.deepEqual((await listed(1)).map((row) => row.name), ["Labor", "Material"]);

    await assert.rejects(
      () =>
        insertEstimateSections(q, {
          canEdit: true,
          userId: "shop",
          projectId: 1,
          existing: [
            { name: "Labor", sortOrder: 0 },
            { name: "Material", sortOrder: 5 },
          ],
          names: ["Other", "labor"],
        }),
      /already on this estimate/,
    );
    assert.deepEqual((await listed(1)).map((row) => row.name), ["Labor", "Material"]);

    await db.exec("begin");
    try {
      await insertEstimateSections(q, {
        canEdit: true,
        userId: "shop",
        projectId: 1,
        existing: [],
        names: ["Other", "Labor"],
      });
      assert.fail("duplicate name should reject the batch");
    } catch (err) {
      assert.match(err instanceof Error ? err.message : "", /already on this estimate/);
    } finally {
      await db.exec("rollback");
    }
    assert.deepEqual((await listed(1)).map((row) => row.name), ["Labor", "Material"]);

    await db.exec("begin");
    let inserts = 0;
    try {
      await insertEstimateSections(
        {
          query: async <T>(text: string, params?: unknown[]) => {
            const rows = (await db.query<T>(text, params)).rows;
            if (/insert into estimate_sections/i.test(text)) {
              inserts += 1;
              if (inserts === 2) throw new Error("stop");
            }
            return rows;
          },
        },
        {
          canEdit: true,
          userId: "shop",
          projectId: 1,
          existing: [
            { name: "Labor", sortOrder: 0 },
            { name: "Material", sortOrder: 5 },
          ],
          names: ["Alpha", "Beta", "Gamma"],
        },
      );
      assert.fail("the second insert should abort the batch");
    } catch (err) {
      assert.match(err instanceof Error ? err.message : "", /stop/);
    } finally {
      await db.exec("rollback");
    }
    assert.deepEqual((await listed(1)).map((row) => row.name), ["Labor", "Material"]);

    const created = await insertEstimateSections(q, {
      canEdit: true,
      userId: "shop",
      projectId: 1,
      existing: [
        { name: "Labor", sortOrder: 0 },
        { name: "Material", sortOrder: 5 },
      ],
      names: SAMPLE,
    });
    assert.deepEqual(created, EXPECTED);
    const rows = await listed(1);
    assert.deepEqual(rows.map((row) => row.name), ["Labor", "Material", ...EXPECTED]);
    assert.deepEqual(
      rows.slice(2).map((row) => row.sort_order),
      EXPECTED.map((_, i) => 6 + i),
    );
    assert.equal(rows.every((row) => row.user_id === "shop"), true);
    assert.equal(rows.filter((row) => row.is_default).map((row) => row.name).join(), "Labor");

    const fresh = await insertEstimateSections(q, {
      canEdit: true,
      userId: "ada",
      projectId: 2,
      existing: [],
      names: ["Zed", "Amy"],
    });
    assert.deepEqual(fresh, ["Zed", "Amy"]);
    const second = await listed(2);
    assert.deepEqual(
      second.map((row) => [row.name, row.sort_order, row.is_default, row.user_id]),
      [
        ["Zed", 0, true, "ada"],
        ["Amy", 1, false, "ada"],
      ],
    );
    await db.close();
  });
});
