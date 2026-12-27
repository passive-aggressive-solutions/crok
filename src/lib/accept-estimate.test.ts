import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { acceptInside, preselectIndustry, type AcceptJob } from "./accept-estimate-core.ts";

const root = new URL("../..", import.meta.url).pathname;

describe("won and accept are one operation", () => {
  it("routes both actions through one function and one transaction", () => {
    const server = readFileSync(`${root}src/lib/accept-estimate.ts`, "utf8");
    const core = readFileSync(`${root}src/lib/accept-estimate-core.ts`, "utf8");
    const jobs = readFileSync(`${root}src/lib/jobs.ts`, "utf8");
    const revisions = readFileSync(`${root}src/lib/revisions.ts`, "utf8");
    const panel = readFileSync(`${root}src/components/revisions-panel.tsx`, "utf8");
    assert.match(jobs, /acceptEstimateOnce\(/);
    assert.match(revisions, /acceptEstimateOnce\(/);
    assert.match(panel, /acceptEstimate\(\{/);
    assert.doesNotMatch(panel, /data-testid="won-estimate"/);
    assert.match(panel, /data-testid="accept-estimate"/);
    assert.match(panel, /params: \{ ref: next\.number \}/);
    const body = core.slice(core.indexOf("export async function acceptInside"));
    assert.ok(core.indexOf("for update") < core.indexOf("source_estimate_id"));
    assert.ok(body.indexOf("assertAcceptable") < body.indexOf("copyBidOntoJob"));
    assert.doesNotMatch(body, /assignWonJobNumberWith/);
    const tx = server.slice(server.indexOf("return withTransaction"));
    assert.doesNotMatch(tx, /getSql\(|shopUsersFor\(|shopIdFor\(|noteChange\(/);
    assert.doesNotMatch(server, /alter\s+table|create\s+table/i);
    assert.doesNotMatch(core, /alter\s+table|create\s+table/i);
  });
});

describe("status menu won uses the same industry picker", () => {
  it("preselects a saved industry and leaves a blank or unknown one empty", () => {
    const choices = ["Electrical", "Mechanical", "General"];
    assert.equal(preselectIndustry("electrical", choices), "Electrical");
    assert.equal(preselectIndustry("  HVAC ", ["HVAC", "General"]), "HVAC");
    assert.equal(preselectIndustry("Food & beverage", choices), "");
    assert.equal(preselectIndustry("", choices), "");
    assert.equal(preselectIndustry(null, choices), "");
    assert.equal(preselectIndustry(undefined, choices), "");
  });

  it("opens the shared picker and does not force General", () => {
    const jobs = readFileSync(`${root}src/lib/jobs.ts`, "utf8");
    const won = jobs.slice(jobs.indexOf("const markWon"));
    assert.doesNotMatch(won, /industry:\s*"General"/);
    assert.match(won, /Pick an industry/);
    assert.match(won, /acceptEstimateOnce\(/);
    const page = readFileSync(`${root}src/routes/jobs.$ref.tsx`, "utf8");
    assert.doesNotMatch(page, /data-testid="estimate-status"/);
    assert.doesNotMatch(page, /<option value="won">/);
    assert.doesNotMatch(page, /WonIndustryForm/);
    assert.doesNotMatch(page, /status:\s*"won"/);
    const panel = readFileSync(`${root}src/components/revisions-panel.tsx`, "utf8");
    assert.match(panel, /WonIndustryForm/);
    assert.match(panel, /savedIndustry=\{job\.industry\}/);
    const form = readFileSync(`${root}src/components/won-industry-form.tsx`, "utf8");
    assert.match(form, /preselectIndustry/);
    assert.match(form, /data-testid="confirm-won-accept"/);
    assert.match(form, /data-testid="industry-seed-preview"/);
    assert.match(form, /aria-label="Industry"/);
  });
});

describe("accepting an estimate", () => {
  let db: import("@electric-sql/pglite").PGlite;
  let calls = 0;
  let seq = 7;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite();
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        year int not null default 2026,
        seq int not null default 1,
        number text not null,
        estimate_number text,
        name text not null default '',
        client text not null default '',
        description text not null default '',
        status text not null default 'estimate',
        bid_state text not null default 'draft',
        source_estimate_id int,
        overhead_pct double precision not null default 10,
        profit_pct double precision not null default 10,
        tax_pct double precision not null default 0,
        tax_exempt boolean not null default false,
        business_pct double precision not null default 0,
        business_tabs text not null default '[]',
        print_show_parts boolean not null default true,
        print_show_notes boolean not null default true,
        print_show_sigs boolean not null default true,
        print_valid_days int not null default 30,
        terms_id int,
        print_logo_id int,
        pm_owner text not null default '',
        pm_notes text not null default '',
        accred_logo_ids text,
        accred_placement text,
        is_test boolean not null default false,
        created_by text,
        crm_account_id text
      );
      create unique index projects_user_number_idx on projects (user_id, number);
      create table estimate_revisions (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        rev int not null,
        status text not null default 'published',
        notes text not null default '',
        baseline double precision not null default 0,
        snapshot text not null default '{}',
        published_by text
      );
      create table line_items (
        id serial primary key,
        user_id text not null,
        project_id int not null,
        section text not null default '',
        part_number text not null default '',
        description text not null default '',
        qty double precision not null default 0,
        unit text not null default 'ea',
        unit_cost double precision not null default 0,
        sort_order int not null default 0,
        part_list_id int,
        line_notes text not null default '',
        purchased boolean not null default false,
        purchased_at timestamptz,
        purchased_by text,
        source_format text,
        price_list text
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        client text not null default '',
        industry text not null default 'General',
        source_ref text not null default '',
        source_rev int not null default 0
      );
      create unique index field_jobs_shop_number_uidx on field_jobs (shop_id, number) where shop_id is not null;
      create unique index field_jobs_shop_source_uidx
        on field_jobs (shop_id, source_ref, source_rev) where shop_id is not null and source_ref <> '';
    `);
  });

  after(async () => {
    await db.close();
  });

  const query = <T>(text: string, params?: unknown[]) => db.query<T>(text, params).then((r) => r.rows);

  function allocate() {
    calls += 1;
    const n = seq;
    seq += 1;
    return Promise.resolve({ seq: n, number: `2026-${String(n).padStart(4, "0")}` });
  }

  async function openJob(job: AcceptJob): Promise<string> {
    const existing = (
      await db.query<{ number: string }>(
        `select number from field_jobs
          where shop_id = 'shop-accept'
            and (number = $1 or (source_ref = $2 and source_rev = $3))
          limit 1`,
        [job.jobNumber, job.estimateNumber, job.rev],
      )
    ).rows[0];
    if (existing) return existing.number;
    await db.query(
      `insert into field_jobs (user_id, shop_id, number, name, client, industry, source_ref, source_rev)
       values ('shop-accept', 'shop-accept', $1, $2, $3, $4, $5, $6)`,
      [job.jobNumber, job.name, job.client, job.industry, job.estimateNumber, job.rev],
    );
    return job.jobNumber;
  }

  async function run(projectId: number, revisionId?: number, industry?: string) {
    await db.exec("begin");
    try {
      const result = await acceptInside(query, {
        projectId,
        shopId: "shop-accept",
        userId: "shop-accept",
        actorUserId: "ada",
        revisionId,
        industry,
        allocate,
        openJob,
      });
      await db.exec("commit");
      return result;
    } catch (err) {
      await db.exec("rollback");
      throw err;
    }
  }

  it("won and accept each open one field job and keep the estimate number", async () => {
    const wonId = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name, client) values ('shop-accept', 'E-2001', 'Won job', 'Acme') returning id`,
      )
    ).rows[0]!.id;
    await db.query(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, sort_order)
       values ('shop-accept', $1, 'Labor', 'Live line', 1, 'ea', 10, 1)`,
      [wonId],
    );
    const before = calls;
    const won = await run(wonId, undefined, "General");
    assert.equal(won.allocated, true);
    assert.equal(won.already, false);
    assert.equal(won.estimateNumber, "E-2001");
    assert.equal(won.jobNumber, "2026-0007");
    assert.equal(calls, before + 1);
    const wonRow = (
      await db.query<{ status: string; number: string; bid_state: string }>(
        `select status, number, bid_state from projects where id = $1`,
        [wonId],
      )
    ).rows[0];
    assert.equal(wonRow?.status, "estimate");
    assert.equal(wonRow?.number, "E-2001");
    assert.equal(wonRow?.bid_state, "accepted");
    const wonCopy = (
      await db.query<{ number: string; status: string; estimate_number: string }>(
        `select number, status, estimate_number from projects where source_estimate_id = $1`,
        [wonId],
      )
    ).rows[0];
    assert.equal(wonCopy?.status, "won");
    assert.equal(wonCopy?.number, "2026-0007");
    assert.equal(wonCopy?.estimate_number, "E-2001");
    const wonJobs = (
      await db.query<{ number: string; industry: string; source_ref: string }>(
        `select number, industry, source_ref from field_jobs where source_ref = 'E-2001'`,
      )
    ).rows;
    assert.equal(wonJobs.length, 1);
    assert.equal(wonJobs[0]?.industry, "General");

    const acceptId = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name, client) values ('shop-accept', 'E-2002', 'Accept job', 'Pine') returning id`,
      )
    ).rows[0]!.id;
    await db.query(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, sort_order, part_list_id)
       values ('shop-accept', $1, 'Material', 'Working copy', 1, 'ea', 5, 1, null),
              ('shop-accept', $1, 'Material', 'Stay', 2, 'ea', 3, 2, 9)`,
      [acceptId],
    );
    const snap = JSON.stringify({
      items: [
        { section: "Labor", partNumber: "", description: "From the bid", qty: 4, unit: "hr", unitCost: 80, partListId: null },
      ],
      overheadPct: 12,
      profitPct: 8,
      taxPct: 0,
      taxExempt: false,
      businessPct: 0,
      businessTabs: [],
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 15,
      termsId: null,
    });
    const revId = (
      await db.query<{ id: number }>(
        `insert into estimate_revisions (user_id, project_id, rev, status, snapshot, published_by)
         values ('shop-accept', $1, 3, 'published', $2, 'ada') returning id`,
        [acceptId, snap],
      )
    ).rows[0]!.id;
    const accept = await run(acceptId, revId, "Electrical");
    assert.equal(accept.allocated, true);
    assert.equal(accept.estimateNumber, "E-2002");
    assert.equal(accept.jobNumber, "2026-0008");
    assert.equal(calls, before + 2);
    const lines = (
      await db.query<{ description: string; part_list_id: number | null }>(
        `select description, part_list_id from line_items where project_id = $1 order by sort_order, id`,
        [acceptId],
      )
    ).rows;
    assert.deepEqual(
      lines.map((line) => line.description),
      ["Working copy", "Stay"],
    );
    const jobLines = (
      await db.query<{ description: string }>(
        `select description from line_items
          where project_id = (select id from projects where source_estimate_id = $1)
          order by description`,
        [acceptId],
      )
    ).rows;
    assert.deepEqual(
      jobLines.map((line) => line.description),
      ["From the bid", "Stay"],
    );
    const rev = (
      await db.query<{ status: string }>(`select status from estimate_revisions where id = $1`, [revId])
    ).rows[0];
    assert.equal(rev?.status, "purchased");
    const opened = (
      await db.query<{ industry: string; source_ref: string; source_rev: number }>(
        `select industry, source_ref, source_rev from field_jobs where number = '2026-0008'`,
      )
    ).rows[0];
    assert.equal(opened?.industry, "Electrical");
    assert.equal(opened?.source_ref, "E-2002");
    assert.equal(Number(opened?.source_rev), 3);
  });

  it("a second won or accept returns the same job and does not take another number", async () => {
    const id = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name) values ('shop-accept', 'E-2003', 'Twice') returning id`,
      )
    ).rows[0]!.id;
    await db.query(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
       values ('shop-accept', $1, 'Material', 'Gear', 1, 'ea', 25)`,
      [id],
    );
    const before = calls;
    const first = await run(id);
    const second = await run(id);
    assert.equal(first.jobNumber, second.jobNumber);
    assert.equal(second.already, true);
    assert.equal(second.allocated, false);
    assert.equal(calls, before + 1);
    const jobs = (await db.query<{ n: number }>(`select count(*)::int as n from field_jobs where source_ref = 'E-2003'`)).rows[0];
    assert.equal(Number(jobs?.n), 1);
    const stored = (
      await db.query<{ number: string; status: string }>(
        `select number, status from projects where id = $1`,
        [id],
      )
    ).rows[0];
    assert.equal(stored?.number, "E-2003");
    assert.equal(stored?.status, "estimate");
    const copied = (
      await db.query<{ number: string }>(`select number from projects where source_estimate_id = $1`, [id])
    ).rows[0];
    assert.equal(copied?.number, first.jobNumber);
  });

  it("a concurrent won and accept take one number", async () => {
    const id = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name) values ('shop-accept', 'E-2004', 'Race') returning id`,
      )
    ).rows[0]!.id;
    await db.query(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
       values ('shop-accept', $1, 'Material', 'Gear', 1, 'ea', 25)`,
      [id],
    );
    const tails = new Map<number, Promise<unknown>>();
    function oneAtATime<T>(key: number, fn: () => Promise<T>): Promise<T> {
      const prev = tails.get(key) ?? Promise.resolve();
      const run = prev.then(fn, fn);
      tails.set(key, run.then(() => undefined, () => undefined));
      return run;
    }
    const before = calls;
    const [a, b] = await Promise.all([oneAtATime(id, () => run(id)), oneAtATime(id, () => run(id))]);
    assert.equal(a.jobNumber, b.jobNumber);
    assert.equal(calls, before + 1);
    const jobs = (await db.query<{ n: number }>(`select count(*)::int as n from field_jobs where source_ref = 'E-2004'`)).rows[0];
    assert.equal(Number(jobs?.n), 1);
    assert.ok(a.allocated !== b.allocated);
  });

  it("a won estimate that already has a number opens that field job and is not renumbered", async () => {
    const id = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, estimate_number, name, status)
         values ('shop-accept', '2026-0042', 'E-2005', 'Repair', 'won') returning id`,
      )
    ).rows[0]!.id;
    const before = calls;
    const result = await run(id);
    assert.equal(result.already, true);
    assert.equal(result.allocated, false);
    assert.equal(result.jobNumber, "2026-0042");
    assert.equal(result.estimateNumber, "E-2005");
    assert.equal(calls, before);
    const jobs = (
      await db.query<{ number: string }>(`select number from field_jobs where source_ref = 'E-2005'`)
    ).rows;
    assert.deepEqual(jobs.map((row) => row.number), ["2026-0042"]);
  });

  it("a sign-off block takes no number", async () => {
    const id = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name) values ('shop-accept', 'E-2006', 'Blocked') returning id`,
      )
    ).rows[0]!.id;
    const before = calls;
    await db.exec("begin");
    await assert.rejects(
      acceptInside(query, {
        projectId: id,
        shopId: "shop-accept",
        userId: "shop-accept",
        actorUserId: "ada",
        allocate,
        assertAcceptable: async () => {
          throw new Error("Needs a sign-off");
        },
        openJob,
      }),
      /sign-off/,
    );
    await db.exec("rollback");
    assert.equal(calls, before);
    const stored = (
      await db.query<{ number: string; status: string; estimate_number: string | null }>(
        `select number, status, estimate_number from projects where id = $1`,
        [id],
      )
    ).rows[0];
    assert.equal(stored?.number, "E-2006");
    assert.equal(stored?.status, "estimate");
    assert.equal(stored?.estimate_number, null);
  });

  it("double Accept creates one field job", async () => {
    const id = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name, client) values ('shop-accept', 'E-DOUBLE', 'Twice', 'Acme') returning id`,
      )
    ).rows[0]!.id;
    await db.query(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost)
       values ('shop-accept', $1, 'Material', 'Gear', 1, 'ea', 25)`,
      [id],
    );
    const first = await run(id, undefined, "Electrical");
    const callsAfter = calls;
    const second = await run(id, undefined, "Electrical");
    assert.equal(first.already, false);
    assert.equal(first.allocated, true);
    assert.equal(second.already, true);
    assert.equal(second.allocated, false);
    assert.equal(second.jobNumber, first.jobNumber);
    assert.equal(calls, callsAfter, "the second Accept does not take another number");
    const jobs = (
      await db.query<{ n: number }>(`select count(*)::int as n from field_jobs where source_ref = 'E-DOUBLE'`)
    ).rows[0];
    assert.equal(jobs?.n, 1);
    const row = (
      await db.query<{ status: string; number: string; bid_state: string }>(
        `select status, number, bid_state from projects where id = $1`,
        [id],
      )
    ).rows[0];
    assert.equal(row?.status, "estimate");
    assert.equal(row?.number, "E-DOUBLE");
    assert.equal(row?.bid_state, "accepted");
  });

  it("does not copy one part-list line twice when the snapshot repeats it", async () => {
    const id = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name, client) values ('shop-accept', 'E-LED', 'High bay', 'Doug') returning id`,
      )
    ).rows[0]!.id;
    await db.query(
      `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, part_list_id)
       values ('shop-accept', $1, 'Material', '', 'LED high-bay fixture', 12, 'ea', 310, 1, 4)`,
      [id],
    );
    const snap = JSON.stringify({
      items: [
        { section: "Labor", partNumber: "", description: "Electrician", qty: 24, unit: "hr", unitCost: 68, partListId: null },
        { section: "Material", partNumber: "", description: "LED high-bay fixture", qty: 12, unit: "ea", unitCost: 310, partListId: null },
        { section: "Material", partNumber: "", description: "LED high-bay fixture", qty: 1, unit: "ea", unitCost: 0, partListId: null },
      ],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [],
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
    });
    await db.query(
      `insert into estimate_revisions (user_id, project_id, rev, status, snapshot, baseline)
       values ('shop-accept', $1, 1, 'published', $2, 3720)`,
      [id, snap],
    );
    const accepted = await run(id, undefined, "Electrical");
    assert.equal(accepted.allocated, true);
    const jobLines = (
      await db.query<{ description: string; qty: number; unit_cost: number; part_number: string }>(
        `select description, qty, unit_cost, part_number from line_items
          where project_id = (select id from projects where source_estimate_id = $1)
          order by sort_order, id`,
        [id],
      )
    ).rows;
    assert.deepEqual(
      jobLines.map((line) => [line.description, Number(line.qty), Number(line.unit_cost), line.part_number]),
      [
        ["LED high-bay fixture", 12, 310, ""],
        ["Electrician", 24, 68, ""],
        ["LED high-bay fixture", 1, 0, ""],
      ],
    );
  });

  it("refuses a revision whose snapshot has no priced lines and takes no job number", async () => {
    const id = (
      await db.query<{ id: number }>(
        `insert into projects (user_id, number, name) values ('shop-accept', 'E-EMPTY', 'Empty labor') returning id`,
      )
    ).rows[0]!.id;
    const snap = JSON.stringify({
      items: [],
      sections: [{ id: 1, name: "Labor", description: "", sortOrder: 0 }],
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [],
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
    });
    const revId = (
      await db.query<{ id: number }>(
        `insert into estimate_revisions (user_id, project_id, rev, status, snapshot)
         values ('shop-accept', $1, 1, 'published', $2) returning id`,
        [id, snap],
      )
    ).rows[0]!.id;
    const before = calls;
    await assert.rejects(run(id, revId, "Electrical"), /no priced lines/);
    assert.equal(calls, before);
    const jobs = (await db.query<{ n: number }>(`select count(*)::int as n from projects where source_estimate_id = $1`, [id])).rows[0];
    assert.equal(Number(jobs?.n), 0);
    const still = (await db.query<{ status: string }>(`select status from estimate_revisions where id = $1`, [revId])).rows[0];
    assert.equal(still?.status, "published");
  });
});

describe("backfill won estimates that have a job number and no field job", () => {
  it("opens those field jobs on the number they already have", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0133_won_field_job_backfill.sql`, "utf8");
    assert.match(mig, /won estimates with a job number and no field job/);
    assert.doesNotMatch(mig, /job_number_ensure|estimate_number_formats|next_seq/);
    await db.exec(`
      create table employees (id serial primary key, shop_id text, user_id text);
      insert into employees (shop_id, user_id) values ('harbor', 'harbor'), ('harbor', 'ada'), ('pine', 'pine-owner');
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        estimate_number text,
        name text not null default '',
        client text not null default '',
        status text not null default 'estimate'
      );
      create table estimate_revisions (
        id serial primary key,
        project_id int,
        rev int,
        status text
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        number text not null,
        name text not null default '',
        client text not null default '',
        industry text not null default 'General',
        source_ref text not null default '',
        source_rev int not null default 0,
        snapshot text not null default '{}',
        year int,
        shop_id text,
        source_project_id int
      );
      create unique index field_jobs_shop_number_uidx on field_jobs (shop_id, number) where shop_id is not null;
      create unique index field_jobs_shop_source_uidx
        on field_jobs (shop_id, source_ref, source_rev) where shop_id is not null and source_ref <> '';
      create table field_folders (
        id serial primary key,
        job_id int not null,
        name text not null,
        locked boolean not null default false,
        parent_id int
      );
      create table field_files (
        id serial primary key,
        job_id int not null,
        folder_id int not null,
        filename text not null,
        body text not null default '',
        size int not null default 0,
        created_by text not null default ''
      );
      create table field_my_jobs (
        user_id text not null,
        job_id int not null,
        primary key (user_id, job_id)
      );
      create table job_cost_codes (
        id serial primary key,
        field_job_id int not null,
        code text not null,
        description text not null default '',
        sort_order double precision not null default 0,
        created_by text not null default ''
      );
      create unique index job_cost_codes_job_code_uq on job_cost_codes (field_job_id, lower(code));
      create table industry_cost_codes (
        id serial primary key,
        shop_id text not null,
        industry text not null,
        code text not null,
        description text not null default '',
        sort_order int not null default 0
      );
      create table industry_seed_docs (
        id serial primary key,
        shop_id text not null,
        industry text not null,
        folder text not null,
        filename text not null,
        body text not null default ''
      );
      create table industry_seed_custom (
        shop_id text not null,
        industry text not null,
        kind text not null,
        primary key (shop_id, industry, kind)
      );
      create table industry_job_seeds (
        field_job_id int primary key,
        shop_id text not null,
        industry text not null,
        cost_codes int not null default 0,
        documents int not null default 0
      );
      insert into projects (user_id, number, estimate_number, name, client, status) values
        ('harbor', '2026-0101', 'E-1001', 'Has job', 'Acme', 'won'),
        ('harbor', '2026-0102', 'E-1002', 'Missing 1', 'Acme', 'won'),
        ('harbor', '2026-0103', 'E-1003', 'Missing 2', 'Acme', 'won'),
        ('harbor', '2026-0104', 'E-1004', 'Missing 3', 'Acme', 'won'),
        ('harbor', 'E-1005', null, 'Still bidding', 'Acme', 'estimate'),
        ('harbor', 'E-1006', null, 'Legacy won', 'Acme', 'won'),
        ('harbor', '2026-0107', 'E-1007', 'Linked', 'Acme', 'won'),
        ('harbor', '2026-0108', 'E-1008', 'Active', 'Acme', 'active'),
        ('harbor', '2026-0109', 'E-1009', 'Missing 4', 'Acme', 'won'),
        ('ada', '2026-0110', 'E-1010', 'Missing 5', 'Acme', 'won'),
        ('pine-owner', '2026-0001', 'P-1', 'Missing 6', 'Pine', 'won'),
        ('pine-owner', '2026-0002', 'P-2', 'Has pine job', 'Pine', 'won'),
        ('pine-owner', 'P-3', null, 'Open pine', 'Pine', 'estimate');
      insert into field_jobs (user_id, shop_id, number, name, source_ref, source_rev) values
        ('harbor', 'harbor', '2026-0101', 'Has job', 'E-1001', 1),
        ('harbor', 'harbor', '2026-0107', 'Linked', 'E-1007', 1),
        ('harbor', 'harbor', '2026-0108', 'Active', 'E-1008', 1),
        ('pine-owner', 'pine', '2026-0002', 'Has pine job', 'P-2', 1),
        ('other', 'other', '2026-0102', 'Other shop', '', 0);
    `);
    const beforeRows = (
      await db.query<{ number: string; estimate_number: string | null; status: string }>(
        `select number, estimate_number, status from projects order by id`,
      )
    ).rows;
    const wouldTouch = Number(
      (
        await db.query<{ n: number }>(
          `select count(*)::int as n from projects p
            where p.status = 'won'
              and nullif(btrim(p.estimate_number), '') is not null
              and not exists (
                select 1 from field_jobs j
                 where (j.number = p.number or j.source_ref = btrim(p.estimate_number))
                   and coalesce(nullif(btrim(j.shop_id), ''), j.user_id) = coalesce(
                     (select e.shop_id from employees e
                       where e.user_id = p.user_id and nullif(btrim(e.shop_id), '') is not null
                       order by e.id limit 1),
                     p.user_id)
              )`,
        )
      ).rows[0]?.n,
    );
    assert.equal(wouldTouch, 6);
    const jobsBefore = Number((await db.query<{ n: number }>(`select count(*)::int as n from field_jobs`)).rows[0]?.n);
    await db.exec(mig);
    const jobsAfter = Number((await db.query<{ n: number }>(`select count(*)::int as n from field_jobs`)).rows[0]?.n);
    assert.equal(jobsAfter - jobsBefore, 6);
    const afterRows = (
      await db.query<{ number: string; estimate_number: string | null; status: string }>(
        `select number, estimate_number, status from projects order by id`,
      )
    ).rows;
    assert.deepEqual(afterRows, beforeRows);
    const ada = (
      await db.query<{ shop_id: string; number: string; source_ref: string }>(
        `select shop_id, number, source_ref from field_jobs where source_ref = 'E-1010'`,
      )
    ).rows[0];
    assert.equal(ada?.shop_id, "harbor");
    assert.equal(ada?.number, "2026-0110");
    const pine = (
      await db.query<{ shop_id: string; user_id: string; number: string }>(
        `select shop_id, user_id, number from field_jobs where source_ref = 'P-1'`,
      )
    ).rows[0];
    assert.equal(pine?.shop_id, "pine");
    assert.equal(pine?.user_id, "pine-owner");
    assert.equal(pine?.number, "2026-0001");
    const legacy = (await db.query<{ n: number }>(`select count(*)::int as n from field_jobs where number = 'E-1006'`)).rows[0];
    assert.equal(Number(legacy?.n), 0);
    const newIds = (
      await db.query<{ id: number }>(
        `select id from field_jobs where source_ref in ('E-1002', 'E-1003', 'E-1004', 'E-1009', 'E-1010', 'P-1') order by id`,
      )
    ).rows;
    assert.equal(newIds.length, 6);
    for (const row of newIds) {
      const folders = Number(
        (await db.query<{ n: number }>(`select count(*)::int as n from field_folders where job_id = $1`, [row.id])).rows[0]?.n,
      );
      const codes = Number(
        (await db.query<{ n: number }>(`select count(*)::int as n from job_cost_codes where field_job_id = $1`, [row.id])).rows[0]?.n,
      );
      const files = (
        await db.query<{ filename: string }>(
          `select filename from field_files where job_id = $1 order by filename`,
          [row.id],
        )
      ).rows.map((file) => file.filename);
      assert.equal(folders, 9);
      assert.equal(codes, 9);
      assert.deepEqual(files, ["closeout-checklist.txt", "daily-report-template.txt", "job-hazard-analysis.txt"]);
    }
    await db.exec(mig);
    const jobsRerun = Number((await db.query<{ n: number }>(`select count(*)::int as n from field_jobs`)).rows[0]?.n);
    assert.equal(jobsRerun, jobsAfter);
    const foldersRerun = Number((await db.query<{ n: number }>(`select count(*)::int as n from field_folders`)).rows[0]?.n);
    assert.equal(foldersRerun, 54);
    await db.close();
  });
});
