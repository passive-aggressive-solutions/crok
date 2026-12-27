/**
 * Family sample companies: allow-list, idempotent load, no expiry, remove that
 * leaves 10000 and 10001 alone, and the software-owner plus step-up gate.
 */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { STEP_UP_GRANT } from "../auth/mfa-methods-core.ts";
import { SAMPLE_COMPANIES } from "./data.ts";
import {
  SAMPLE_REMOVE_CONFIRM,
  FAMILY_SAMPLES_DENIED,
  familySampleState,
  assertFamilyShopId,
  loadFamilySamples,
  removeFamilySamples,
  type Q,
} from "./core.ts";
import { FAMILY_SAMPLES_SCOPE, loadFamilySamplesGated, removeFamilySamplesGated } from "./gate.ts";
import { FAMILY_SAMPLE_SHOP_IDS, isFamilySampleShopId, visibleCompanyRows, visibleCompanyShopIds } from "./ids.ts";

const LOCAL = { CROK_AUTH_MODE: "local" };
const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };
const owner = { userId: "soft-owner", softwareOwner: true };
const other = { userId: "biz-owner", softwareOwner: false };
const root = join(import.meta.dirname, "..", "..", "..");

type Db = { exec: (sql: string) => Promise<unknown>; query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> };

async function migrated(): Promise<{ db: Db; q: Q }> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite() as unknown as Db;
  const dir = join(root, "migrations");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) await db.exec(await readFile(join(dir, name), "utf8"));
  const q: Q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  return { db, q };
}

async function tx<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.exec("begin");
  try {
    const out = await fn();
    await db.exec("commit");
    return out;
  } catch (err) {
    await db.exec("rollback");
    throw err;
  }
}

async function count(q: Q, sql: string, params: unknown[] = []): Promise<number> {
  const rows = await q<{ n: number }>(sql, params);
  return Number(rows[0]?.n ?? 0);
}

async function liveShops(q: Q) {
  await q("insert into company (id, name, shop_id) values (1, 'Controls', '10000'), (2, 'Second Sample Services LLC', '10001') on conflict (id) do update set name = excluded.name, shop_id = excluded.shop_id");
  for (const shop of ["10000", "10001"]) {
    await q("insert into employees (shop_id, user_id, name, email, role) values ($1, $2, 'Live Person', $3, 'owner')", [shop, "live-" + shop, shop + "@live.example"]);
    await q("insert into parts (user_id, shop_id, part_number, description, unit_cost) values ($1, $1, '1756-L83E', 'Live part', 1)", [shop]);
    await q("insert into projects (user_id, shop_id, year, seq, number, name, client, status, bid_state) values ($1, $1, 2026, 101, 'E-26-0101', 'Live estimate', 'Live client', 'estimate', 'accepted')", [shop]);
  }
}

async function snapshot(q: Q, shop: string): Promise<string> {
  const rows = await q<Record<string, number>>(
    "select (select count(*) from company where shop_id = $1)::int as company, (select count(*) from employees where shop_id = $1)::int as employees, (select count(*) from parts where user_id = $1)::int as parts, (select count(*) from projects where user_id = $1)::int as projects",
    [shop],
  );
  return JSON.stringify(rows[0]);
}

describe("Family sample shop ids", () => {
  it("allows only 20000-20005 and refuses the live shops", () => {
    assert.deepEqual(SAMPLE_COMPANIES.map((c) => c.shopId), [...FAMILY_SAMPLE_SHOP_IDS]);
    for (const bad of ["10000", "10001", "20006", "1999", "", " ", "sample-owner"]) {
      assert.equal(isFamilySampleShopId(bad), false, bad);
      assert.throws(() => assertFamilyShopId(bad), /not a family sample shop/, bad);
    }
    for (const id of FAMILY_SAMPLE_SHOP_IDS) assert.equal(assertFamilyShopId(" " + id + " "), id);
    for (const company of SAMPLE_COMPANIES) {
      assert.match(company.name, / \(Sample\)$/);
      assert.equal(company.projects.length, 3, company.name);
      assert.ok(company.parts.length >= 10 && company.parts.length <= 15, company.name);
      assert.doesNotMatch(JSON.stringify(company), /\bford\b/i, company.name);
    }
  });

  it("hides the sample shops from everyone but the software owner", () => {
    const rows = [{ shopId: "10000" }, { shopId: "20000" }, { shopId: "20005" }];
    assert.deepEqual(visibleCompanyRows(rows, false), [{ shopId: "10000" }]);
    assert.equal(visibleCompanyRows(rows, true).length, 3);
    assert.deepEqual(visibleCompanyShopIds(["10000", "10001", "20003"], false), ["10000", "10001"]);
  });
});

describe("Family sample load and remove", () => {
  it("loads once, never expires, and removes only the sample shops", async () => {
    const { db, q } = await migrated();
    await liveShops(q);
    const before10000 = await snapshot(q, "10000");
    const before10001 = await snapshot(q, "10001");
    const timeCodes = await count(q, "select count(*)::int as n from time_codes");

    await assert.rejects(loadFamilySamples(q, other), new RegExp(FAMILY_SAMPLES_DENIED));
    assert.deepEqual(await familySampleState(q, other), { canManage: false, shops: [] });

    const first = await tx(db, () => loadFamilySamples(q, owner));
    assert.deepEqual(first.loaded, [...FAMILY_SAMPLE_SHOP_IDS]);
    assert.deepEqual(first.skipped, []);
    assert.equal(await count(q, "select count(*)::int as n from company where shop_id like '2000_'"), 6);
    assert.equal(await count(q, "select count(*)::int as n from projects where user_id like '2000_'"), 18);
    assert.equal(await count(q, "select count(*)::int as n from demo_company"), 0);
    assert.equal(await count(q, "select count(*)::int as n from time_codes"), timeCodes);
    assert.equal(await count(q, "select count(*)::int as n from employees where shop_id like '2000_' and user_id is not null"), 0);
    const parts = SAMPLE_COMPANIES.reduce((n, c) => n + c.parts.length, 0);
    assert.equal(await count(q, "select count(*)::int as n from parts where user_id like '2000_'"), parts);
    const lines = await count(q, "select count(*)::int as n from line_items where user_id like '2000_'");
    assert.ok(lines > 100);
    assert.equal(await count(q, "select count(*)::int as n from estimate_sections where user_id = '20001'") >= 6, true);

    const state = await familySampleState(q, owner);
    assert.equal(state.canManage, true);
    assert.ok(state.shops.every((shop) => shop.loaded && shop.projects === 3));

    const again = await tx(db, () => loadFamilySamples(q, owner));
    assert.deepEqual(again.loaded, []);
    assert.deepEqual(again.skipped, [...FAMILY_SAMPLE_SHOP_IDS]);
    assert.equal(await count(q, "select count(*)::int as n from projects where user_id like '2000_'"), 18);
    assert.equal(await snapshot(q, "10000"), before10000);
    assert.equal(await snapshot(q, "10001"), before10001);

    await q("insert into user_prefs (user_id, temp_unit, active_shop_id) values ('soft-owner', 'F', '20001')");
    await assert.rejects(removeFamilySamples(q, owner, "yes"), new RegExp(SAMPLE_REMOVE_CONFIRM));
    await assert.rejects(removeFamilySamples(q, other, "YES"), new RegExp(FAMILY_SAMPLES_DENIED));
    const gone = await tx(db, () => removeFamilySamples(q, owner, "YES"));
    assert.deepEqual(gone.removed, [...FAMILY_SAMPLE_SHOP_IDS]);
    assert.ok(gone.rows > 100);
    for (const id of FAMILY_SAMPLE_SHOP_IDS) {
      assert.equal(await snapshot(q, id), JSON.stringify({ company: 0, employees: 0, parts: 0, projects: 0 }), id);
      assert.equal(await count(q, "select count(*)::int as n from line_items where user_id = $1", [id]), 0);
      assert.equal(await count(q, "select count(*)::int as n from crm_accounts where shop_id = $1", [id]), 0);
      assert.equal(await count(q, "select count(*)::int as n from office_locations where shop_id = $1", [id]), 0);
    }
    assert.equal(await snapshot(q, "10000"), before10000);
    assert.equal(await snapshot(q, "10001"), before10001);
    assert.equal(await count(q, "select count(*)::int as n from user_prefs where active_shop_id is not null"), 0);

    const reload = await tx(db, () => loadFamilySamples(q, owner));
    assert.deepEqual(reload.loaded, [...FAMILY_SAMPLE_SHOP_IDS]);
  });

  it("refuses a range shop that is not a sample", async () => {
    const { db, q } = await migrated();
    await q("insert into company (id, name, shop_id) values (1, 'Real Co', '20002')");
    await assert.rejects(tx(db, () => loadFamilySamples(q, owner)), /20002 is a company that is not a sample/);
    assert.equal(await count(q, "select count(*)::int as n from company where shop_id like '2000_' and name like '%(Sample)'"), 0);
    await assert.rejects(tx(db, () => removeFamilySamples(q, owner, "YES")), /20002 is a company that is not a sample/);
    assert.equal(await count(q, "select count(*)::int as n from company where shop_id = '20002'"), 1);
  });

  it("needs the software owner and a step-up grant before it changes anything", async () => {
    const { db, q } = await migrated();
    await assert.rejects(loadFamilySamplesGated(q, other, "", LOCAL), new RegExp(FAMILY_SAMPLES_DENIED));
    await assert.rejects(tx(db, () => loadFamilySamplesGated(q, owner, "", LOCAL)), (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT);
    assert.equal(await count(q, "select count(*)::int as n from company where shop_id like '2000_'"), 0);
    await assert.rejects(removeFamilySamplesGated(q, owner, "", LOCAL, "no"), new RegExp(SAMPLE_REMOVE_CONFIRM));
    await assert.rejects(tx(db, () => removeFamilySamplesGated(q, owner, "", LOCAL, "YES")), (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT);

    await q(
      "insert into shop_mfa_step (id, user_id, action, scope, method, expires_at) values ('g-load', 'soft-owner', 'company.sample-load', $1, 'passkey', now() + interval '10 minutes')",
      [FAMILY_SAMPLES_SCOPE],
    );
    const done = await tx(db, () => loadFamilySamplesGated(q, owner, "g-load", LOCAL));
    assert.equal(done.loaded.length, 6);
    await assert.rejects(tx(db, () => loadFamilySamplesGated(q, owner, "g-load", LOCAL)));
    await q(
      "insert into shop_mfa_step (id, user_id, action, scope, method, expires_at) values ('g-rm', 'soft-owner', 'company.sample-remove', $1, 'passkey', now() + interval '10 minutes')",
      [FAMILY_SAMPLES_SCOPE],
    );
    const gone = await tx(db, () => removeFamilySamplesGated(q, owner, "g-rm", LOCAL, "YES"));
    assert.equal(gone.removed.length, 6);
    const demo = await tx(db, () => loadFamilySamplesGated(q, owner, "", DEMO));
    assert.equal(demo.loaded.length, 6);
  });

  it("wires the server, the hidden control, and the step-up actions", () => {
    const read = (rel: string) => readFileSync(join(root, rel), "utf8");
    const server = read("src/lib/family-samples/server.ts");
    assert.match(server, /authMiddleware/);
    assert.match(server, /inShopTransaction/);
    assert.match(server, /noteChange/);
    const gate = read("src/lib/family-samples/gate.ts");
    assert.match(gate, /commitMajorStep\(/);
    assert.match(gate, /company\.sample-load/);
    assert.match(gate, /company\.sample-remove/);
    const ui = read("src/components/family-samples.tsx");
    assert.match(ui, /if \(!q\.data\?\.canManage\) return null/);
    assert.match(ui, /typed\.trim\(\) === "YES"/);
    assert.match(read("src/components/company-shops.tsx"), /<FamilySamplesButton \/>/);
    assert.doesNotMatch(read("src/lib/family-samples/core.ts"), /insert into demo_company|insert into time_codes/);
  });
});
