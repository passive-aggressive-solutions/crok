/**
 * Owner and admin are per-shop. A foreign shop's owner or admin is refused on every
 * job read and write that used to skip the shop filter; an owner still works every
 * job on their own shop, including one opened under another user id.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "./accounting-core.ts";
import { JOB_NOT_IN_SHOP_MESSAGE } from "./job-guard-core.ts";
import {
  addCostCodeFor,
  archiveCostCodeFor,
  getFieldJobFiles,
  listCostCodesFor,
  listFieldJobsFor,
  reorderCostCodesFor,
  resolveExpenseJob,
  scopeFrom,
  setMyJobFor,
  type ShopActor,
} from "./job-shop-actions.ts";

const src = (f: string) => readFileSync(join(import.meta.dirname, f), "utf8");

const owner = (): ShopActor => ({
  role: "owner",
  isOwner: true,
  isDeveloper: false,
  platformDeveloper: false,
});
const admin = (): ShopActor => ({
  role: "admin",
  isOwner: false,
  isDeveloper: false,
  platformDeveloper: false,
  access: { job: "edit" },
});

describe("foreign shop owner and admin are refused; in-shop owner still works", () => {
  let q: Query;
  let dougJob: number;
  let dougOpen: number;
  let zedJob: number;
  let elec: number;
  let pipe: number;

  const dougOwner = owner();
  const zedOwner = owner();
  const zedAdmin = admin();
  const dougScope = () => scopeFrom(dougOwner, "doug", ["doug-owner"]);
  const zedScope = (me: ShopActor, userId: string) => scopeFrom(me, "zed", ["zed", userId]);

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        client text not null default '',
        industry text not null default 'General',
        source_ref text not null default '',
        source_rev int not null default 0,
        year int,
        source_project_id int,
        created_at timestamptz not null default now()
      );
      create table projects (
        id serial primary key,
        status text not null default ''
      );
      create table field_my_jobs (
        user_id text not null,
        job_id int not null references field_jobs(id) on delete cascade,
        primary key (user_id, job_id)
      );
      create table field_folders (
        id serial primary key,
        job_id int not null references field_jobs(id) on delete cascade,
        name text not null
      );
      create table field_files (
        id serial primary key,
        job_id int not null references field_jobs(id) on delete cascade,
        folder_id int not null,
        filename text not null,
        created_at timestamptz not null default now(),
        deleted_at timestamptz
      );
      create table job_cost_codes (
        id serial primary key,
        field_job_id int not null,
        code text not null,
        description text not null default '',
        active boolean not null default true,
        sort_order double precision not null default 0,
        is_test boolean not null default false,
        is_default boolean not null default false,
        created_by text not null default '',
        updated_at timestamptz not null default now()
      );
    `);
    dougJob = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name, year) values ('pam', 'doug', '2026-000010', 'Mill', 2026) returning id`,
    ))[0].id;
    dougOpen = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name, year) values ('pam', 'doug', '2026-000012', 'No year', null) returning id`,
    ))[0].id;
    zedJob = (await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name, year) values ('zed', 'zed', '2026-000099', 'Other', 2026) returning id`,
    ))[0].id;
    const dougFolder = (await q<{ id: number }>(`insert into field_folders (job_id, name) values ($1, 'Plans') returning id`, [dougJob]))[0].id;
    const zedFolder = (await q<{ id: number }>(`insert into field_folders (job_id, name) values ($1, 'Plans') returning id`, [zedJob]))[0].id;
    await q(`insert into field_files (job_id, folder_id, filename) values ($1, $2, 'plans.pdf')`, [dougJob, dougFolder]);
    await q(`insert into field_files (job_id, folder_id, filename) values ($1, $2, 'secret.pdf')`, [zedJob, zedFolder]);
    elec = (await q<{ id: number }>(
      `insert into job_cost_codes (field_job_id, code, description, sort_order) values ($1, 'ELEC', 'Electrical', 1) returning id`,
      [dougJob],
    ))[0].id;
    pipe = (await q<{ id: number }>(
      `insert into job_cost_codes (field_job_id, code, description, sort_order) values ($1, 'PIPE', 'Piping', 2) returning id`,
      [dougJob],
    ))[0].id;
    await q(
      `insert into job_cost_codes (field_job_id, code, description, sort_order) values ($1, 'ZED', 'Foreign', 1)`,
      [zedJob],
    );
  });

  const refused = (p: Promise<unknown>) => assert.rejects(p, (err: Error) => err.message === JOB_NOT_IN_SHOP_MESSAGE);
  const notFound = (p: Promise<unknown>) => assert.rejects(p, (err: Error) => err.message === "Job not found");

  const foreigners = [
    { label: "owner", me: zedOwner, userId: "zed" },
    { label: "admin", me: zedAdmin, userId: "zed-admin" },
  ];

  for (const who of foreigners) {
    const scope = () => zedScope(who.me, who.userId);

    it(`listFieldJobs refuses a foreign-shop ${who.label}`, async () => {
      const rows = await listFieldJobsFor<{ number: string; file_names: string }>(q, who.userId, scope(), 2026, 2026);
      const numbers = rows.map((r) => r.number);
      assert.deepEqual(numbers, ["2026-000099"]);
      assert.ok(!rows.some((r) => String(r.file_names).includes("plans.pdf")));
    });

    it(`getFieldJob refuses a foreign-shop ${who.label} and does not return files`, async () => {
      await notFound(getFieldJobFiles(q, scope(), dougJob));
      await assert.rejects(getFieldJobFiles(q, scope(), dougJob), (err: Error) => err.message === "Job not found" && !/plans\.pdf/.test(err.message));
    });

    it(`setMyJob refuses a foreign-shop ${who.label}`, async () => {
      await refused(setMyJobFor(q, who.userId, scope(), dougJob, true));
      const pins = await q(`select 1 from field_my_jobs where user_id = $1 and job_id = $2`, [who.userId, dougJob]);
      assert.equal(pins.length, 0);
    });

    it(`listCostCodes refuses a foreign-shop ${who.label}`, async () => {
      await refused(listCostCodesFor(q, who.me, scope(), dougJob));
    });

    it(`addCostCode refuses a foreign-shop ${who.label}`, async () => {
      const before = await q(`select id from job_cost_codes where field_job_id = $1`, [dougJob]);
      await refused(addCostCodeFor(q, who.me, scope(), who.userId, { fieldJobId: dougJob, code: "LEAK", description: "nope" }));
      const after = await q(`select id from job_cost_codes where field_job_id = $1`, [dougJob]);
      assert.equal(after.length, before.length);
    });

    it(`archiveCostCode refuses a foreign-shop ${who.label}`, async () => {
      await refused(archiveCostCodeFor(q, who.me, scope(), { id: elec, fieldJobId: dougJob, active: false }));
      const row = await q<{ active: boolean }>(`select active from job_cost_codes where id = $1`, [elec]);
      assert.equal(row[0].active, true);
    });

    it(`reorderCostCodes refuses a foreign-shop ${who.label}`, async () => {
      await refused(reorderCostCodesFor(q, who.me, scope(), { fieldJobId: dougJob, ids: [pipe, elec] }));
      const row = await q<{ sort_order: number }>(`select sort_order from job_cost_codes where id = $1`, [elec]);
      assert.equal(Number(row[0].sort_order), 1);
    });

    it(`addExpenseReceipt refuses a foreign-shop ${who.label}`, async () => {
      await refused(resolveExpenseJob(q, scope(), "2026-000010"));
    });
  }

  it("an in-shop owner lists every job on the shop, including another user's and a null year", async () => {
    const rows = await listFieldJobsFor<{ number: string }>(q, "doug-owner", dougScope(), 2026, 2026);
    const numbers = rows.map((r) => r.number).sort();
    assert.deepEqual(numbers, ["2026-000010", "2026-000012"]);
    const older = await listFieldJobsFor<{ number: string }>(q, "doug-owner", dougScope(), 2024, 2026);
    assert.deepEqual(older.map((r) => r.number), []);
    assert.ok(!numbers.includes("2026-000099"));
  });

  it("an in-shop owner getFieldJob returns that shop's files", async () => {
    const job = await getFieldJobFiles(q, dougScope(), dougJob);
    assert.equal(job.number, "2026-000010");
    assert.deepEqual(job.files, ["plans.pdf"]);
    await notFound(getFieldJobFiles(q, dougScope(), zedJob));
  });

  it("getFieldJob uses the same message for a missing id and another shop's job", async () => {
    const missing = await getFieldJobFiles(q, dougScope(), 9_999_999).then(
      () => "",
      (err: Error) => err.message,
    );
    const foreign = await getFieldJobFiles(q, dougScope(), zedJob).then(
      () => "",
      (err: Error) => err.message,
    );
    assert.equal(missing, "Job not found");
    assert.equal(foreign, missing);
  });

  it("an in-shop owner setMyJob pins their shop's job", async () => {
    const pinned = await setMyJobFor(q, "doug-owner", dougScope(), dougJob, true);
    assert.equal(pinned.mine, true);
    const rows = await q(`select 1 from field_my_jobs where user_id = 'doug-owner' and job_id = $1`, [dougJob]);
    assert.equal(rows.length, 1);
    await refused(setMyJobFor(q, "doug-owner", dougScope(), zedJob, true));
  });

  it("an in-shop owner lists, adds, archives and reorders cost codes", async () => {
    const listed = await listCostCodesFor(q, dougOwner, dougScope(), dougJob);
    assert.ok(listed.some((c) => c.code === "ELEC"));
    await addCostCodeFor(q, dougOwner, dougScope(), "doug-owner", { fieldJobId: dougJob, code: "hvac", description: "Mechanical" });
    const added = await listCostCodesFor(q, dougOwner, dougScope(), dougJob);
    assert.ok(added.some((c) => c.code === "HVAC"));
    const code = await archiveCostCodeFor(q, dougOwner, dougScope(), { id: elec, fieldJobId: dougJob, active: false });
    assert.equal(code, "ELEC");
    const archived = await listCostCodesFor(q, dougOwner, dougScope(), dougJob);
    assert.equal(archived.find((c) => c.code === "ELEC")?.active, false);
    await reorderCostCodesFor(q, dougOwner, dougScope(), { fieldJobId: dougJob, ids: [pipe, elec] });
    const order = await q<{ code: string; sort_order: number }>(
      `select code, sort_order from job_cost_codes where field_job_id = $1 and code in ('ELEC', 'PIPE') order by sort_order, id`,
      [dougJob],
    );
    assert.deepEqual(order.map((r) => r.code), ["PIPE", "ELEC"]);
    await refused(listCostCodesFor(q, dougOwner, dougScope(), zedJob));
  });

  it("an in-shop owner addExpenseReceipt resolves their job and not the other shop", async () => {
    assert.deepEqual(await resolveExpenseJob(q, dougScope(), "2026-000010"), { number: "2026-000010" });
    assert.equal(await resolveExpenseJob(q, dougScope(), "missing"), null);
    await refused(resolveExpenseJob(q, dougScope(), "2026-000099"));
  });

  it("a null-year job opened under another user id is still on the current-year list", async () => {
    const rows = await listFieldJobsFor<{ number: string; id: number }>(q, "doug-owner", dougScope(), 2026, 2026);
    assert.ok(rows.some((r) => r.id === dougOpen || Number(r.id) === dougOpen));
  });

  it("the platform developer may still read a job on another shop", async () => {
    const dev: ShopActor = { role: "developer", isOwner: false, isDeveloper: true, platformDeveloper: true };
    const scope = scopeFrom(dev, "doug", ["dev-user"]);
    const job = await getFieldJobFiles(q, scope, zedJob);
    assert.deepEqual(job.files, ["secret.pdf"]);
  });

  it("the server functions call the shop gate", () => {
    const jobs = src("field-jobs.ts");
    assert.match(jobs, /listFieldJobsFor/);
    assert.match(jobs, /getFieldJobFiles/);
    assert.match(jobs, /setMyJobFor/);
    const codes = src("cost-codes.ts");
    for (const name of ["listCostCodesFor", "addCostCodeFor", "archiveCostCodeFor", "reorderCostCodesFor"]) {
      assert.match(codes, new RegExp(name));
    }
    const receipt = src("ingest.ts");
    assert.match(receipt, /resolveExpenseJob\(/);
    assert.match(receipt, /from field_jobs where number = \$1 and \(\$2::boolean or user_id = any\(\$3::text\[\]\) or shop_id = \$4\)/);
  });
});
