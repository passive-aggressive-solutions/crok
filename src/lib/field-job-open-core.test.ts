import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ALLOCATE_INCREMENT_SQL, assignWonJobNumberWith, formatEstimateNumber } from "./estimate-number-core.ts";

const root = new URL("../..", import.meta.url).pathname;
const ddl = /alter\s+table|create\s+table/i;

describe("accept after a restart", () => {
  it("opens the job on the caller's transaction and does not change tables", () => {
    const accept = readFileSync(`${root}src/lib/accept-estimate.ts`, "utf8");
    const once = accept.slice(accept.indexOf("export async function acceptEstimateOnce"));
    assert.ok(once.includes("ensureFieldJobs"), "accept checks field jobs");
    assert.ok(
      once.indexOf("ensureFieldJobs") < once.indexOf("withTransaction"),
      "the catalog check finishes before the accept transaction opens",
    );
    assert.ok(once.indexOf("shopIdFor") < once.indexOf("withTransaction"));
    const txBody = once.slice(once.indexOf("withTransaction"));
    assert.doesNotMatch(txBody, /getSql\(|shopUsersFor\(|shopIdFor\(|noteChange\(/);
    assert.match(once, /allocateJobNumber\([\s\S]*tx\)/);
    assert.match(once, /openFieldJob\(\{[\s\S]*shopId,[\s\S]*users,[\s\S]*tx,/);
    assert.doesNotMatch(once, /beginAcceptTransaction/);
    const revisions = readFileSync(`${root}src/lib/revisions.ts`, "utf8");
    assert.match(revisions, /acceptEstimateOnce\(/);
    const panel = readFileSync(`${root}src/components/revisions-panel.tsx`, "utf8");
    assert.match(panel, /acceptEstimate\(/);
    assert.doesNotMatch(panel, /data-testid="won-estimate"/);
    assert.match(panel, /data-testid="accept-estimate"/);
    assert.match(panel, /to: "\/jobs\/\$ref"/);

    const field = readFileSync(`${root}src/lib/field-jobs.ts`, "utf8");
    const open = field.slice(field.indexOf("export async function openFieldJob"), field.indexOf("export const listJobYears"));
    assert.match(open, /const sql = input\.tx \?\? \(await getSql\(\)\)/);
    assert.match(open, /await ensure\(sql\)/);
    assert.doesNotMatch(open, /await ensure\(base\)/);
    assert.doesNotMatch(open, /const base = await getSql\(\)/);
    const txBranch = open.match(/if \(input\.tx\) \{([\s\S]*?)\} else \{/)?.[1] ?? "";
    assert.ok(txBranch.length > 0);
    assert.doesNotMatch(txBranch, /shopUsersFor|getSql|noteChange|shopIdFor/);
    assert.match(field, /to_regclass\('public\.field_jobs'\)/);
    assert.doesNotMatch(field, ddl);
    assert.doesNotMatch(readFileSync(`${root}src/lib/user-prefs.ts`, "utf8"), ddl);
    assert.doesNotMatch(readFileSync(`${root}src/lib/nav-pins.ts`, "utf8"), ddl);

    const jobs = readFileSync(`${root}src/lib/jobs.ts`, "utf8");
    const won = jobs.slice(jobs.indexOf("const markWon"));
    assert.match(won, /acceptEstimateOnce\(/);
    assert.doesNotMatch(won, /assignWonJobNumber\(/);
  });

  it("accepts one job number quickly without a setup flag", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0127_estimate_number_format.sql`, "utf8");
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        year int not null default 2026,
        seq int not null default 1,
        number text not null,
        estimate_number text,
        name text not null default '',
        status text not null default 'estimate',
        created_at timestamptz not null default now()
      );
      create unique index projects_user_number_idx on projects (user_id, number);
      insert into projects (user_id, year, seq, number, name) values
        ('shop-accept', 2026, 10, 'E-0010-2026', 'open');
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text
      );
    `);
    await db.exec(mig);
    const projectId = (await db.query<{ id: number }>(`select id from projects where number = 'E-0010-2026'`)).rows[0]!.id;
    const query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    async function allocate() {
      await db.query(`select set_config('crok.shop_id', 'shop-accept', true), set_config('crok.user_id', 'ada', true)`);
      await db.query(`select job_number_ensure('shop-accept')`);
      const row = (await db.query<{
        allocated: number | string;
        prefix: string;
        pad_width: number;
        year_suffix: boolean;
        year_sep: string;
        year_first: boolean;
      }>(ALLOCATE_INCREMENT_SQL, ["shop-accept", "job"])).rows[0];
      if (!row) throw new Error("no number");
      const seq = Number(row.allocated);
      return {
        seq,
        number: formatEstimateNumber(
          {
            prefix: row.prefix,
            padWidth: Number(row.pad_width),
            yearSuffix: row.year_suffix,
            yearSep: row.year_sep,
            yearFirst: row.year_first,
          },
          seq,
          2026,
        ),
      };
    }

    const started = performance.now();
    await db.exec("begin");
    let jobNumber = "";
    try {
      const assigned = await assignWonJobNumberWith(query, allocate, projectId, "shop-accept");
      assert.equal(assigned.allocated, true);
      jobNumber = assigned.jobNumber;
      await db.query(
        `insert into field_jobs (user_id, shop_id, number, name) values ('shop-accept', 'shop-accept', $1, 'opened')`,
        [jobNumber],
      );
    } finally {
      await db.exec("commit");
    }
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1000, `accept took ${elapsed}ms`);

    const jobs = (await db.query<{ number: string }>(`select number from field_jobs`)).rows.map((row) => row.number);
    assert.deepEqual(jobs, [jobNumber]);
    const stored = (await db.query<{ number: string; estimate_number: string }>(
      `select number, estimate_number from projects where id = $1`,
      [projectId],
    )).rows[0];
    assert.equal(stored?.estimate_number, "E-0010-2026");
    assert.equal(stored?.number, jobNumber);

    await db.exec("begin");
    try {
      const again = await assignWonJobNumberWith(query, allocate, projectId, "shop-accept");
      assert.equal(again.allocated, false);
      assert.equal(again.jobNumber, jobNumber);
    } finally {
      await db.exec("commit");
    }
    const still = (await db.query<{ number: string }>(`select number from field_jobs`)).rows.map((row) => row.number);
    assert.deepEqual(still, [jobNumber]);
    await db.close();
  });

  it("adds missing field job and preference columns, leaves numbers alone, and can run twice", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0129_field_jobs_user_prefs.sql`, "utf8");
    assert.match(mig, /add column if not exists year/);
    assert.match(mig, /add column if not exists pinned_modules/);
    assert.match(mig, /add column if not exists menu_pinned/);
    assert.doesNotMatch(mig, /delete\s+from\s+field_jobs/i);
    await db.exec(`
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        number text not null,
        name text not null,
        client text not null default '',
        industry text not null default 'General',
        source_ref text not null default '',
        source_rev int not null default 0,
        snapshot text not null default '{}',
        created_at timestamptz not null default now()
      );
      insert into field_jobs (user_id, number, name, created_at)
      values ('owner-user', '2026-0001', 'kept', '2026-03-01T16:00:00Z');
      create table user_prefs (
        user_id text primary key,
        temp_unit text not null default 'F'
      );
      insert into user_prefs (user_id, temp_unit) values ('owner-user', 'C');
    `);
    await db.exec(mig);
    await db.exec(mig);
    const cols = (await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'field_jobs'`,
    )).rows.map((row) => row.column_name);
    for (const name of ["year", "shop_id", "office_id"]) assert.ok(cols.includes(name), name);
    const job = (await db.query<{ number: string; year: number }>(`select number, year from field_jobs`)).rows[0];
    assert.equal(job?.number, "2026-0001");
    assert.equal(Number(job?.year), 2026);
    const prefs = (await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'user_prefs'`,
    )).rows.map((row) => row.column_name);
    assert.ok(prefs.includes("pinned_modules"));
    assert.ok(prefs.includes("menu_pinned"));
    const unit = (await db.query<{ temp_unit: string }>(`select temp_unit from user_prefs`)).rows[0];
    assert.equal(unit?.temp_unit, "C");
    const tables = (await db.query<{ t: string }>(
      `select to_regclass(name)::text as t from unnest(array[
         'public.field_folders', 'public.field_files', 'public.field_my_jobs',
         'public.field_folder_rules', 'public.field_industries', 'public.field_upload'
       ]) as name`,
    )).rows.map((row) => row.t);
    assert.equal(tables.includes(null as unknown as string), false);
    await db.close();
  });
});
