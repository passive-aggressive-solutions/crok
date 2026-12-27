import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const sqlText = await readFile(join(import.meta.dirname, "..", "migrations", "0091_sample_role_access.sql"), "utf8");
const repair094 = await readFile(join(import.meta.dirname, "..", "migrations", "0094_sample_marker_and_chief_time.sql"), "utf8");

test("0091 only inserts missing grants for sample-seed people", () => {
  assert.match(sqlText, /0091/);
  assert.match(sqlText, /@sample\.invalid/);
  assert.match(sqlText, /sample-chief/);
  assert.match(sqlText, /not exists/);
  assert.doesNotMatch(sqlText, /update\s+employee_access/i);
  assert.doesNotMatch(sqlText, /delete\s+from\s+employee_access/i);
  assert.doesNotMatch(sqlText, /shop_id in \('sample-owner'/);
});

test("repair fills missing sample grants and leaves stronger ones and real shops alone", async () => {
  const db = new PGlite();
  await db.exec(`
    create table employees (
      id serial primary key,
      shop_id text not null,
      user_id text,
      name text not null,
      email text not null default '',
      role text not null default 'estimator',
      active boolean not null default true
    );
    create table employee_access (
      employee_id int not null,
      module_id text not null,
      access text not null default 'none',
      primary key (employee_id, module_id)
    );
  `);
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  const chief = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('sample-owner', 'sample-chief', 'Quinn', 'quinn@sample.invalid', 'chief_estimator') returning id`,
  ))[0].id;
  const raised = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('sample-owner', 'sample-admin', 'Morgan', 'morgan@sample.invalid', 'admin') returning id`,
  ))[0].id;
  const lex = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('sample-lexington', 'sample-lex-est', 'Noah', 'noah@sample.invalid', 'estimator') returning id`,
  ))[0].id;
  const real = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('harbor-real', 'real-chief', 'Pat', 'pat@company.com', 'chief_estimator') returning id`,
  ))[0].id;
  const seated = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('sample-owner', 'doug-1', 'Doug', 'doug@company.com', 'owner') returning id`,
  ))[0].id;
  const custom = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('sample-owner', 'sample-extra', 'Extra', 'extra@sample.invalid', 'apprentice') returning id`,
  ))[0].id;
  await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'estimate', 'admin')`, [chief]);
  await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'time', 'admin'), ($1, 'estimate', 'admin')`, [raised]);
  await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'account', 'admin')`, [seated]);

  await db.exec(sqlText);
  await db.exec(sqlText);

  const access = async (id) => {
    const rows = await q(`select module_id, access from employee_access where employee_id = $1 order by module_id`, [id]);
    return Object.fromEntries(rows.map((r) => [r.module_id, r.access]));
  };

  const chiefAccess = await access(chief);
  assert.equal(chiefAccess.time, "edit");
  assert.equal(chiefAccess.estimate, "admin");
  assert.equal(chiefAccess.crok, "none");
  assert.equal(Object.keys(chiefAccess).length, 13);

  const raisedAccess = await access(raised);
  assert.equal(raisedAccess.time, "admin", "a higher grant is not downgraded to the seed's edit");
  assert.equal(raisedAccess.estimate, "admin");
  assert.equal(raisedAccess.job, "edit");

  const lexAccess = await access(lex);
  assert.equal(lexAccess.time, "edit");
  assert.equal(lexAccess.estimate, "edit");

  assert.deepEqual(await access(real), {});
  assert.deepEqual(await access(custom), {}, "a sample email with a role outside the seed map is not granted");
  assert.deepEqual(await access(seated), { account: "admin" }, "a real owner in the sample shop is not granted");
});

test("0094 deletes nothing and only fills a missing chief Time default", () => {
  const sql = repair094.replace(/--[^\n]*/g, "");
  assert.match(repair094, /0094/);
  assert.match(repair094.replace(/\n-- /g, " "), /deletes nothing/i);
  assert.match(sql, /@sample\.invalid/);
  assert.match(sql, /chief_estimator/);
  assert.match(sql, /jsonb_build_object\('time', 'edit'\)/);
  assert.doesNotMatch(sql, /delete\s+from\s+employee_access/i);
  assert.doesNotMatch(sql, /update\s+employee_access/i);
  assert.doesNotMatch(sql, /shop_id in \('sample-owner'/);
});

test("0094 leaves a real owner's 0091 grants in place and adds a missing Time default", async () => {
  const db = new PGlite();
  await db.exec(`
    create table employees (
      id serial primary key,
      shop_id text not null,
      user_id text,
      name text not null,
      email text not null default '',
      role text not null default 'estimator',
      active boolean not null default true
    );
    create table employee_access (
      employee_id int not null,
      module_id text not null,
      access text not null default 'none',
      primary key (employee_id, module_id)
    );
    create table shop_roles (
      id serial primary key,
      shop_id text not null,
      slug text not null,
      label text not null,
      is_system boolean not null default false,
      defaults text not null default '{}',
      unique (shop_id, slug)
    );
  `);
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  const owner = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('sample-owner', 'doug-1', 'Doug', 'doug@company.com', 'owner') returning id`,
  ))[0].id;
  const modules = ["estimate", "job", "time", "recruit", "account", "report", "expense", "material", "manufacture", "storage", "chat", "mail", "crok"];
  for (const moduleId of modules) {
    await q(`insert into employee_access (employee_id, module_id, access) values ($1, $2, 'admin')`, [owner, moduleId]);
  }
  const chief = (await q(
    `insert into employees (shop_id, user_id, name, email, role) values ('sample-lexington', 'sample-chief', 'Quinn', 'quinn@sample.invalid', 'chief_estimator') returning id`,
  ))[0].id;
  await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'time', 'none')`, [chief]);
  await q(
    `insert into shop_roles (shop_id, slug, label, defaults) values
      ('sample-lexington', 'chief_estimator', 'Chief Estimator', '{"estimate":"admin","job":"edit"}'),
      ('sample-owner', 'chief_estimator', 'Chief Estimator', '{"estimate":"admin","time":"none"}'),
      ('harbor', 'estimator', 'Estimator', '{"estimate":"edit"}')`,
  );

  await db.exec(repair094);
  await db.exec(repair094);

  const ownerRows = await q(`select module_id, access from employee_access where employee_id = $1 order by module_id`, [owner]);
  assert.equal(ownerRows.length, 13);
  assert.ok(ownerRows.every((r) => r.access === "admin"));
  const chiefTime = await q(`select access from employee_access where employee_id = $1 and module_id = 'time'`, [chief]);
  assert.deepEqual(chiefTime, [{ access: "none" }]);
  const roles = await q(`select shop_id, slug, defaults from shop_roles order by shop_id, slug`);
  const byKey = Object.fromEntries(roles.map((r) => [`${r.shop_id}:${r.slug}`, JSON.parse(r.defaults)]));
  assert.equal(byKey["sample-lexington:chief_estimator"].time, "edit");
  assert.equal(byKey["sample-lexington:chief_estimator"].estimate, "admin");
  assert.equal(byKey["sample-owner:chief_estimator"].time, "none");
  assert.equal(byKey["harbor:estimator"].time, undefined);
});
