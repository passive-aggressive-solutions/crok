import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { STEP_UP_GRANT, type Q } from "./auth/mfa-methods-core.ts";
import {
  LOCATION_DENIED,
  SCOPE_DENIED,
  SHARED_READ_ONLY,
  assertPartWritable,
  assertShopWritable,
  canSetModuleScope,
  commitModuleScope,
  editorScope,
  isOpenScope,
  openScope,
  partsScopeClause,
  resolveModuleScope,
  visibleShopIds,
} from "./module-scope-core.ts";
import { PART_OFFICE_REQUIRED, partOfficeFor } from "./part-office.ts";

const LOCAL = { CROK_AUTH_MODE: "local" };
const root = join(import.meta.dirname, "..", "..");

async function db() {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const q: Q = async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows;
  await pg.exec(`
    create table company (id int primary key, name text not null, shop_id text not null);
    create table office_locations (
      id serial primary key,
      shop_id text not null,
      name text not null,
      is_main boolean not null default false,
      active boolean not null default true,
      sort_order int not null default 0
    );
    create table parts (
      id serial primary key,
      user_id text not null,
      shop_id text,
      part_number text not null default '',
      description text not null default ''
    );
    create table projects (
      id serial primary key,
      user_id text not null,
      shop_id text,
      number text not null default ''
    );
    create table part_lists (
      id serial primary key,
      user_id text not null,
      project_id int not null,
      name text not null
    );
    create table shop_mfa_step (
      id text primary key,
      user_id text not null,
      action text not null,
      scope text not null default '',
      method text not null,
      challenge_id text not null default '',
      expires_at timestamptz not null,
      used_at timestamptz,
      created_at timestamptz not null default now()
    );
    create table shop_mfa_hold (
      user_id text not null,
      action text not null,
      scope text not null default '',
      expires_at timestamptz not null,
      primary key (user_id, action, scope)
    );
  `);
  await pg.exec(readFileSync(join(root, "migrations/0268_module_scope.sql"), "utf8"));
  await q(`insert into company (id, name, shop_id) values (1, 'North', 'shop-a'), (2, 'Plant', 'shop-b')`);
  await q(
    `insert into office_locations (id, shop_id, name, is_main) values
      (1, 'shop-a', 'Lexington', true), (2, 'shop-a', 'Louisville', false), (3, 'shop-a', 'Frankfort', false),
      (4, 'shop-b', 'Plant west', true), (5, 'shop-b', 'Plant east', false)`,
  );
  await q(
    `insert into parts (user_id, shop_id, part_number, description) values
      ('shop-a', 'shop-a', 'WIRE', 'Home wire'),
      ('shop-b', 'shop-b', 'BUS', 'Plant bus')`,
  );
  return { pg, q };
}

async function grant(q: Q, id: string, userId: string, scope: string) {
  await q(
    `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
     values ($1, $2, 'module.scope', $3, 'passkey', now() + interval '10 minutes')`,
    [id, userId, scope],
  );
}

describe("module scope", () => {
  it("lets an owner or the software owner set scope, and keeps an admin out", () => {
    assert.equal(canSetModuleScope({ role: "owner", softwareOwner: false }), true);
    assert.equal(canSetModuleScope({ role: "viewer", softwareOwner: true }), true);
    assert.equal(canSetModuleScope({ role: "admin", softwareOwner: false }), false);
    assert.equal(canSetModuleScope({ role: "estimator", softwareOwner: false }), false);
    assert.equal(isOpenScope(openScope("shop-a", "estimate")), true);
    const clause = partsScopeClause([{ shopId: "shop-a", locationIds: [1, 2], readOnly: false }]);
    assert.doesNotMatch(clause.sql, /office_id is null/);
    assert.match(clause.sql, /office_id = any/);
  });

  it("keeps an unscoped module on the home company, requires step-up, writes an audit row, and rejects a shared write", async () => {
    const { q } = await db();
    const untouched = await resolveModuleScope(q, { shopId: "shop-a", moduleId: "job" });
    assert.equal(isOpenScope(untouched), true);
    assert.deepEqual(visibleShopIds(untouched, "parts"), ["shop-a"]);
    assert.deepEqual(untouched.locationIds, null);

    const admin = { userId: "ada", shopId: "shop-a", role: "admin", softwareOwner: false };
    await grant(q, "admin-grant", "ada", "shop-a:estimate");
    await assert.rejects(
      commitModuleScope(
        q,
        admin,
        "admin-grant",
        LOCAL,
        { moduleId: "estimate", locationIds: [1], shares: [{ shopId: "shop-b", moduleId: "manufacture", locationId: 4 }] },
        ["estimate", "manufacture"],
      ),
      new RegExp(SCOPE_DENIED),
    );
    const unused = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'admin-grant'`);
    assert.equal(unused[0]?.used_at ?? null, null);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from module_scope`))[0]?.n, 0);

    const owner = { userId: "owen", shopId: "shop-a", role: "owner", softwareOwner: false };
    await assert.rejects(
      commitModuleScope(
        q,
        owner,
        "",
        LOCAL,
        { moduleId: "estimate", locationIds: [1, 2], shares: [{ shopId: "shop-b", moduleId: "manufacture", locationId: 4 }] },
        ["estimate", "manufacture"],
      ),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from module_scope_audit`))[0]?.n, 0);

    await grant(q, "owen-grant", "owen", "shop-a:estimate");
    await commitModuleScope(
      q,
      owner,
      "owen-grant",
      LOCAL,
      { moduleId: "estimate", locationIds: [1, 2], shares: [{ shopId: "shop-b", moduleId: "manufacture", locationId: 4 }] },
      ["estimate", "manufacture"],
    );

    const home = await resolveModuleScope(q, { shopId: "shop-a", moduleId: "estimate" });
    assert.deepEqual(home.locationIds, [1, 2]);
    assert.deepEqual(home.sharedReadShopIds, []);
    assert.equal(isOpenScope(home), false);
    const job = await resolveModuleScope(q, { shopId: "shop-a", moduleId: "job" });
    assert.equal(isOpenScope(job), true, "a module with no scope row stays on today's company-wide read");

    const editor = await editorScope(q, "shop-a", "estimate");
    assert.deepEqual(editor.locationIds, [1, 2]);
    assert.deepEqual(editor.shares, [{ shopId: "shop-b", moduleId: "manufacture", locationId: 4 }]);

    const plant = await resolveModuleScope(q, { shopId: "shop-b", moduleId: "manufacture", officeId: 4 });
    assert.deepEqual(plant.sharedReadShopIds, ["shop-a"]);
    assert.deepEqual(visibleShopIds(plant, "parts"), ["shop-b", "shop-a"]);
    const otherOffice = await resolveModuleScope(q, { shopId: "shop-b", moduleId: "manufacture", officeId: 5 });
    assert.deepEqual(otherOffice.sharedReadShopIds, []);
    const otherModule = await resolveModuleScope(q, { shopId: "shop-b", moduleId: "estimate", officeId: 4 });
    assert.deepEqual(otherModule.sharedReadShopIds, []);
    assert.deepEqual(visibleShopIds(plant, "estimates"), ["shop-b"]);
    assert.deepEqual(visibleShopIds(plant, "jobs"), ["shop-b"]);

    const audit = await q<{ actor_id: string; before_json: { locations: number[] | null }; after_json: { shares: { shopId: string }[] } }>(
      `select actor_id, before_json, after_json from module_scope_audit`,
    );
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.actor_id, "owen");
    assert.equal(audit[0]?.before_json.locations, null);
    assert.equal(audit[0]?.after_json.shares.some((share) => share.shopId === "shop-b"), true);

    assert.doesNotThrow(() => assertPartWritable(plant, { userId: "shop-b", shopId: "shop-b", officeId: null }));
    assert.throws(() => assertPartWritable(plant, { userId: "shop-a", shopId: "shop-a", officeId: null }), new RegExp(SHARED_READ_ONLY));
    assert.throws(() => assertShopWritable(plant, "shop-a"), new RegExp(SHARED_READ_ONLY));
    assert.doesNotThrow(() => assertShopWritable(plant, "shop-b"));
    assert.throws(() => assertPartWritable(home, { userId: "shop-a", shopId: "shop-a", officeId: 3 }), new RegExp(LOCATION_DENIED));
    assert.doesNotThrow(() => assertPartWritable(home, { userId: "shop-a", shopId: "shop-a", officeId: 1 }));
    assert.throws(() => assertPartWritable(home, { userId: "shop-a", shopId: "shop-a", officeId: null }), new RegExp(LOCATION_DENIED));

    const spent = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'owen-grant'`);
    assert.ok(spent[0]?.used_at);
  });

  it("backfills a missing office, refuses a company with none, and defaults an import", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite();
    const q: Q = async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows;
    await pg.exec(`
      create table parts (
        id serial primary key,
        user_id text not null,
        shop_id text,
        part_number text not null default '',
        description text not null default ''
      );
      create table office_locations (
        id serial primary key,
        shop_id text not null,
        name text not null,
        is_main boolean not null default false
      );
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        home_office_id int
      );
    `);
    await q(`insert into office_locations (id, shop_id, name, is_main) values (10, '10000', 'Warren HQ', true), (11, '10001', 'Frankenthal HQ', true), (12, '10001', 'Yard', false)`);
    await q(`insert into employees (shop_id, user_id, home_office_id) values ('10001', 'importer', 12)`);
    await q(`insert into parts (user_id, shop_id, part_number) values ('10000', '10000', 'MAIN-1'), ('10001', '10001', 'SECOND-1')`);
    await q(`insert into parts (user_id, shop_id, part_number) values ('bare', 'bare', 'NO-OFFICE')`);
    await q(`delete from parts where shop_id = 'bare'`);
    await q(`insert into parts (user_id, shop_id, part_number) values ('plain', 'plain', 'LOW')`);
    await q(`insert into office_locations (id, shop_id, name, is_main) values (20, 'plain', 'Second', false), (21, 'plain', 'First', false)`);
    await pg.exec(readFileSync(join(root, "migrations/0268_module_scope.sql"), "utf8"));
    const filled = await q<{ part_number: string; office_id: number }>(`select part_number, office_id from parts order by part_number`);
    assert.equal(filled.find((row) => row.part_number === "MAIN-1")?.office_id, 10);
    assert.equal(filled.find((row) => row.part_number === "SECOND-1")?.office_id, 11);
    assert.equal(filled.find((row) => row.part_number === "LOW")?.office_id, 20);
    const report = await q<{ shop_id: string; office_id: number; reason: string }>(
      `select shop_id, office_id, reason from part_office_backfill_report`,
    );
    assert.equal(report.length, 1);
    assert.equal(report[0]?.shop_id, "plain");
    assert.equal(report[0]?.office_id, 20);
    assert.equal(report[0]?.reason, "no_main_office");
    await assert.rejects(
      q(`insert into parts (user_id, shop_id, part_number, office_id) values ('10000', '10000', 'X', 11)`),
      /not in this company/,
    );
    const home = await partOfficeFor(q, { shopId: "10001", userId: "importer" });
    assert.equal(home, 12);
    const main = await partOfficeFor(q, { shopId: "10001" });
    assert.equal(main, 11);
    await assert.rejects(partOfficeFor(q, { shopId: "empty" }), new RegExp(PART_OFFICE_REQUIRED));
  });

  it("wires the catalog, part lists, and the estimating API to the helper", () => {
    const parts = readFileSync(join(root, "src/lib/parts.ts"), "utf8");
    const list = parts.slice(parts.indexOf("export const listParts"), parts.indexOf("export const catalogStats"));
    assert.match(list, /where user_id = \$1/);
    assert.match(list, /moduleScopeFor\(/);
    assert.match(parts, /guardPartWrite\(/);
    assert.match(readFileSync(join(root, "src/lib/part-lists.ts"), "utf8"), /assertShopWritable\(/);
    const api = readFileSync(join(root, "src/lib/module-api-estimating.ts"), "utf8");
    assert.match(api, /resolveModuleScope\(/);
    assert.match(api, /visibleShopIds\(scope, "estimates"\)/);
    const migration = readFileSync(join(root, "migrations/0268_module_scope.sql"), "utf8");
    assert.match(migration, /data_kind in \('parts', 'part_lists', 'jobs', 'estimates'\)/);
    assert.match(migration, /force row level security/);
    assert.match(migration, /module_scope_audit is append-only/);
    assert.match(readFileSync(join(root, "src/routes/material.tsx"), "utf8"), /data-testid="part-shared"/);
    assert.match(readFileSync(join(root, "src/routes/settings.tsx"), "utf8"), /ModuleScopePane/);
    assert.doesNotMatch(readFileSync(join(root, "src/components/module-scope-pane.tsx"), "utf8"), /doug|Doug|private-surname/i);
  });
});
