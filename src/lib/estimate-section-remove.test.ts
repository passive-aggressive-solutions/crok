import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { STEP_UP_GRANT } from "./auth/mfa-methods-core.ts";
import { applyEstimateSectionRemove } from "./estimate-section-remove.ts";
import type { EstimateSection } from "./estimate-sections-core.ts";

const LOCAL = { CROK_AUTH_MODE: "local" };
const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };

function panels(): EstimateSection[] {
  return [
    { id: 1, projectId: 9, name: "Panel A", sortOrder: 0, isDefault: true },
    { id: 2, projectId: 9, name: "Panel B", sortOrder: 1, isDefault: false },
  ];
}

async function db() {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const q = async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows;
  await pg.exec(`
    create table estimate_sections (
      id int primary key,
      user_id text not null,
      project_id int not null,
      name text not null,
      is_default boolean not null default false
    );
    create table line_items (
      id int primary key,
      project_id int not null,
      estimate_section_id int,
      description text not null
    );
  `);
  return q;
}

async function seed(q: Awaited<ReturnType<typeof db>>) {
  await q(
    `insert into estimate_sections (id, user_id, project_id, name, is_default) values
      (1, 'ada', 9, 'Panel A', true),
      (2, 'ada', 9, 'Panel B', false)`,
  );
  for (let i = 1; i <= 6; i += 1) {
    await q(`insert into line_items (id, project_id, estimate_section_id, description) values ($1, 9, 1, $2)`, [
      i,
      `line ${i}`,
    ]);
  }
}

async function snapshot(q: Awaited<ReturnType<typeof db>>) {
  const sections = await q<{ id: number; is_default: boolean }>(
    `select id, is_default from estimate_sections order by id`,
  );
  const lines = await q<{ id: number; estimate_section_id: number }>(
    `select id, estimate_section_id from line_items order by id`,
  );
  return { sections, lines };
}

describe("remove a section that still has lines", () => {
  it("refuses an empty grant before any line moves or the section is deleted", async () => {
    const q = await db();
    await seed(q);
    const items = Array.from({ length: 6 }, () => ({ estimateSectionId: 1 }));
    for (const grantId of ["", "   ", undefined] as const) {
      await assert.rejects(
        applyEstimateSectionRemove(
          q,
          "ada",
          { id: 9, sections: panels(), items },
          { id: 1, confirmName: "YES", grantId },
          LOCAL,
          "ada",
        ),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message, STEP_UP_GRANT);
          return true;
        },
      );
    }
    const after = await snapshot(q);
    assert.deepEqual(
      after.sections.map((row) => row.id),
      [1, 2],
    );
    assert.equal(after.lines.length, 6);
    assert.ok(after.lines.every((row) => row.estimate_section_id === 1));
  });

  it("still moves lines when step-up is off, and does not delete them", async () => {
    const q = await db();
    await seed(q);
    const items = Array.from({ length: 6 }, () => ({ estimateSectionId: 1 }));
    await applyEstimateSectionRemove(
      q,
      "ada",
      { id: 9, sections: panels(), items },
      { id: 1, confirmName: "YES", grantId: "" },
      DEMO,
      "ada",
    );
    const after = await snapshot(q);
    assert.deepEqual(
      after.sections.map((row) => [row.id, row.is_default]),
      [[2, true]],
    );
    assert.equal(after.lines.length, 6);
    assert.ok(after.lines.every((row) => row.estimate_section_id === 2));
  });

  it("removes an empty section without a grant while step-up is on", async () => {
    const q = await db();
    await seed(q);
    await q(`insert into estimate_sections (id, user_id, project_id, name, is_default) values (3, 'ada', 9, 'Spare', false)`);
    const sections: EstimateSection[] = [...panels(), { id: 3, projectId: 9, name: "Spare", sortOrder: 2, isDefault: false }];
    await applyEstimateSectionRemove(
      q,
      "ada",
      { id: 9, sections, items: Array.from({ length: 6 }, () => ({ estimateSectionId: 1 })) },
      { id: 3, confirmName: "yes", grantId: "" },
      LOCAL,
      "ada",
    );
    const after = await snapshot(q);
    assert.deepEqual(
      after.sections.map((row) => row.id),
      [1, 2],
    );
    assert.equal(after.lines.length, 6);
    assert.ok(after.lines.every((row) => row.estimate_section_id === 1));
  });

  it("keeps the only section that still has lines, and still requires YES", async () => {
    const q = await db();
    await seed(q);
    const only = [panels()[0]!];
    const items = Array.from({ length: 6 }, () => ({ estimateSectionId: 1 }));
    await assert.rejects(
      applyEstimateSectionRemove(q, "ada", { id: 9, sections: only, items }, { id: 1, confirmName: "YES", grantId: "" }, LOCAL, "ada"),
      /Keep this section/,
    );
    await assert.rejects(
      applyEstimateSectionRemove(
        q,
        "ada",
        { id: 9, sections: panels(), items },
        { id: 1, confirmName: "Panel A", grantId: "" },
        LOCAL,
        "ada",
      ),
      /Type YES to remove it/,
    );
    const after = await snapshot(q);
    assert.deepEqual(
      after.sections.map((row) => row.id),
      [1, 2],
    );
    assert.equal(after.lines.length, 6);
    assert.ok(after.lines.every((row) => row.estimate_section_id === 1));
    const src = readFileSync(join(import.meta.dirname, "estimate-section-remove.ts"), "utf8");
    assert.ok(src.indexOf("commitMajorStep(") < src.indexOf("update line_items"));
    assert.ok(src.indexOf("update line_items") < src.indexOf("delete from estimate_sections"));
    assert.match(src.slice(src.indexOf("commitMajorStep("), src.indexOf("async ()")), /actorUserId/);
    const deletes = [...src.matchAll(/delete from estimate_sections[\s\S]*?\);/g)];
    assert.equal(deletes.length, 2);
    for (const hit of deletes) assert.match(hit[0], /dataUserId/);
    assert.doesNotMatch(src, /delete from line_items/);
    assert.doesNotMatch(src, /withTransaction/);
  });
});

const SHOP = "sample-owner";
const SEAT = "ada";

function clonedJob(): {
  id: number;
  sections: EstimateSection[];
  items: { estimateSectionId: number }[];
} {
  return {
    id: 92,
    sections: [
      { id: 107, projectId: 92, name: "VL B-107", sortOrder: 0, isDefault: true },
      { id: 178, projectId: 92, name: "Copy of VL B-107", sortOrder: 1, isDefault: false },
    ],
    items: Array.from({ length: 17 }, () => ({ estimateSectionId: 178 })),
  };
}

async function clonedDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const q = async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows;
  await pg.exec(`
    create table estimate_sections (
      id int primary key,
      user_id text not null,
      project_id int not null,
      name text not null,
      is_default boolean not null default false
    );
    create table line_items (
      id int primary key,
      project_id int not null,
      estimate_section_id int,
      description text not null
    );
    create table shop_mfa_step (
      id text primary key,
      user_id text not null,
      action text not null,
      scope text not null,
      method text not null,
      expires_at timestamptz not null,
      used_at timestamptz
    );
  `);
  await q(
    `insert into estimate_sections (id, user_id, project_id, name, is_default) values
      (107, $1, 92, 'VL B-107', true),
      (178, $1, 92, 'Copy of VL B-107', false)`,
    [SHOP],
  );
  for (let i = 1; i <= 17; i += 1) {
    await q(`insert into line_items (id, project_id, estimate_section_id, description) values ($1, 92, 178, $2)`, [
      i,
      `copied line ${i}`,
    ]);
  }
  await q(
    `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
     values ('grant-ada', $1, 'section.remove', '92:178', 'passkey', now() + interval '10 minutes')`,
    [SEAT],
  );
  return q;
}

describe("remove a cloned section when the signer is not the shop id", () => {
  it("spends the signer's grant and deletes the shop's section", async () => {
    const q = await clonedDb();
    const proof = await applyEstimateSectionRemove(
      q,
      SHOP,
      clonedJob(),
      { id: 178, confirmName: "YES", grantId: "grant-ada" },
      LOCAL,
      SEAT,
    );
    assert.equal(proof?.method, "passkey");
    assert.equal(proof?.spent, true);
    assert.equal(proof?.committed, true);
    const sections = await q<{ id: number; user_id: string }>(
      `select id, user_id from estimate_sections order by id`,
    );
    assert.deepEqual(
      sections.map((row) => row.id),
      [107],
    );
    assert.equal(sections[0]?.user_id, SHOP);
    const lines = await q<{ estimate_section_id: number }>(`select estimate_section_id from line_items order by id`);
    assert.equal(lines.length, 17);
    assert.ok(lines.every((row) => row.estimate_section_id === 107));
    const grant = await q<{ user_id: string; used_at: string | null }>(
      `select user_id, used_at from shop_mfa_step where id = 'grant-ada'`,
    );
    assert.equal(grant[0]?.user_id, SEAT);
    assert.ok(grant[0]?.used_at);
  });

  it("refuses the shop id for the grant and leaves the cloned section in place", async () => {
    const q = await clonedDb();
    await assert.rejects(
      applyEstimateSectionRemove(
        q,
        SHOP,
        clonedJob(),
        { id: 178, confirmName: "YES", grantId: "grant-ada" },
        LOCAL,
        SHOP,
      ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, STEP_UP_GRANT);
        return true;
      },
    );
    const sections = await q<{ id: number }>(`select id from estimate_sections order by id`);
    assert.deepEqual(
      sections.map((row) => row.id),
      [107, 178],
    );
    const lines = await q<{ estimate_section_id: number }>(`select estimate_section_id from line_items`);
    assert.equal(lines.length, 17);
    assert.ok(lines.every((row) => row.estimate_section_id === 178));
    const grant = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'grant-ada'`);
    assert.equal(grant[0]?.used_at ?? null, null);
  });

  it("deletes an empty shop section with the shop id while the signer is someone else", async () => {
    const q = await clonedDb();
    await q(
      `insert into estimate_sections (id, user_id, project_id, name, is_default) values (179, $1, 92, 'Spare', false)`,
      [SHOP],
    );
    const sections: EstimateSection[] = [
      ...clonedJob().sections,
      { id: 179, projectId: 92, name: "Spare", sortOrder: 2, isDefault: false },
    ];
    const proof = await applyEstimateSectionRemove(
      q,
      SHOP,
      { id: 92, sections, items: clonedJob().items },
      { id: 179, confirmName: "YES", grantId: "" },
      LOCAL,
      SEAT,
    );
    assert.equal(proof, null);
    const left = await q<{ id: number }>(`select id from estimate_sections order by id`);
    assert.deepEqual(
      left.map((row) => row.id),
      [107, 178],
    );
    const grant = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'grant-ada'`);
    assert.equal(grant[0]?.used_at ?? null, null);
  });
});
