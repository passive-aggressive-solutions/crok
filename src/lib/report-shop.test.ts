/**
 * Report writes repeat the caller's owner/shop predicate. Another shop's id,
 * a coworker's private report, and a missing id all answer "Report not found."
 * and leave the row alone.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Query } from "./accounting-core.ts";
import { REPORT_NOT_FOUND, deleteReportOwned, moveReportOwned, updateReportOwned } from "./report-writes.ts";

const ada = { userId: "ada", shopId: "shop-a" };
const bea = { userId: "bea", shopId: "shop-b" };
const MINE = "11111111-1111-4111-8111-111111111111";
const MATE = "22222222-2222-4222-8222-222222222222";
const SHARED = "33333333-3333-4333-8333-333333333333";
const THEIRS = "44444444-4444-4444-8444-444444444444";
const GONE = "55555555-5555-4555-8555-555555555555";

let q: Query;

async function rejected(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

async function nameOf(id: string): Promise<string> {
  const rows = await q<{ name: string; scope: string; owner_user_id: string; shop_id: string }>(
    `select name, scope, owner_user_id, shop_id from report_defs where id = $1::uuid`,
    [id],
  );
  return `${rows[0].scope}|${rows[0].owner_user_id}|${rows[0].shop_id}|${rows[0].name}`;
}

describe("report writes repeat the owner and shop", { concurrency: 1 }, () => {
  before(async () => {
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table report_defs (
        id uuid primary key,
        shop_id text not null,
        owner_user_id text not null,
        scope text not null check (scope in ('user', 'shop')),
        name text not null,
        dataset text not null,
        spec jsonb not null default '{}'::jsonb,
        base_standard_id text,
        created_by text not null,
        updated_by text,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
    `);
    await q(
      `insert into report_defs (id, shop_id, owner_user_id, scope, name, dataset, spec, created_by) values
        ($1::uuid, 'shop-a', 'ada', 'user', 'Mine', 'jobs', '{}', 'ada'),
        ($2::uuid, 'shop-a', 'cam', 'user', 'Cam private', 'jobs', '{}', 'cam'),
        ($3::uuid, 'shop-a', 'cam', 'shop', 'Shop shared', 'jobs', '{}', 'cam'),
        ($4::uuid, 'shop-b', 'bea', 'shop', 'Their shared', 'jobs', '{}', 'bea')`,
      [MINE, MATE, SHARED, THEIRS],
    );
  });

  it("updates the caller's report and refuses the other shop with the missing-id message", async () => {
    const patch = { name: "Mine renamed", dataset: "jobs", spec: "{}", updatedBy: "ada" };
    await updateReportOwned(q, MINE, ada, patch);
    assert.equal(await nameOf(MINE), "user|ada|shop-a|Mine renamed");
    const missing = await rejected(updateReportOwned(q, GONE, ada, patch));
    const foreign = await rejected(updateReportOwned(q, THEIRS, ada, { ...patch, name: "Stolen" }));
    const mate = await rejected(updateReportOwned(q, MATE, ada, { ...patch, name: "Stolen private" }));
    assert.equal(missing, REPORT_NOT_FOUND);
    assert.equal(foreign, missing);
    assert.equal(mate, missing);
    assert.equal(await nameOf(THEIRS), "shop|bea|shop-b|Their shared");
    assert.equal(await nameOf(MATE), "user|cam|shop-a|Cam private");
    await updateReportOwned(q, SHARED, ada, { ...patch, name: "Shop renamed" });
    assert.equal(await nameOf(SHARED), "shop|cam|shop-a|Shop renamed");
    const outsider = await rejected(updateReportOwned(q, SHARED, bea, { ...patch, name: "Taken" }));
    assert.equal(outsider, missing);
    assert.equal(await nameOf(SHARED), "shop|cam|shop-a|Shop renamed");
  });

  it("deletes and moves only a report the caller owns or shares", async () => {
    const foreignDelete = await rejected(deleteReportOwned(q, THEIRS, ada));
    const missingDelete = await rejected(deleteReportOwned(q, GONE, ada));
    assert.equal(foreignDelete, REPORT_NOT_FOUND);
    assert.equal(missingDelete, foreignDelete);
    assert.equal(await nameOf(THEIRS), "shop|bea|shop-b|Their shared");
    const foreignMove = await rejected(moveReportOwned(q, THEIRS, ada, "user"));
    assert.equal(foreignMove, REPORT_NOT_FOUND);
    assert.equal(await nameOf(THEIRS), "shop|bea|shop-b|Their shared");
    await moveReportOwned(q, MINE, ada, "shop");
    assert.equal(await nameOf(MINE), "shop|ada|shop-a|Mine renamed");
    await deleteReportOwned(q, MATE, { userId: "cam", shopId: "shop-a" });
    const gone = await q<{ n: number }>(`select count(*)::int as n from report_defs where id = $1::uuid`, [MATE]);
    assert.equal(Number(gone[0].n), 0);
  });

  it("the report server functions call the owned writes after the role check", () => {
    const src = readFileSync(join(import.meta.dirname, "report.ts"), "utf8");
    const save = src.slice(src.indexOf("export const saveReport"), src.indexOf("export const deleteReport"));
    assert.ok(save.indexOf("canWriteReport") < save.indexOf("updateReportOwned"));
    assert.doesNotMatch(save, /where id = \$1::uuid`/);
    const del = src.slice(src.indexOf("export const deleteReport"), src.indexOf("export const moveReport"));
    assert.ok(del.indexOf("canWriteReport") < del.indexOf("deleteReportOwned"));
    assert.match(src, /moveReportOwned/);
    assert.doesNotMatch(src, /delete from report_defs where id = \$1::uuid/);
  });
});
