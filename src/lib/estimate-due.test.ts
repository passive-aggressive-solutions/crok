import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadProjectReview, openContractReview, saveReviewAnswers, syncEstimateBidDue } from "./contract-review-store.ts";
import {
  ESTIMATE_CREATE_REQUIRED,
  assertNewEstimate,
  civilDate,
  estimateDueForSave,
  newEstimateBlock,
} from "./estimate-due.ts";

const root = join(import.meta.dirname, "../..");

describe("estimate due date", () => {
  it("requires a name, a customer, and a real due date to create an estimate", () => {
    assert.equal(newEstimateBlock({ name: " ", client: "Northwind", bidDue: "2026-12-01" }), ESTIMATE_CREATE_REQUIRED);
    assert.equal(newEstimateBlock({ name: "Cedar switchgear", client: "  ", bidDue: "2026-12-01" }), ESTIMATE_CREATE_REQUIRED);
    assert.equal(newEstimateBlock({ name: "Cedar switchgear", client: "Northwind", bidDue: "" }), ESTIMATE_CREATE_REQUIRED);
    assert.equal(newEstimateBlock({ name: "Cedar switchgear", client: "Northwind", bidDue: "2026-02-31" }), "Use a real date.");
    assert.equal(newEstimateBlock({ name: "  Cedar switchgear ", client: " Northwind ", bidDue: "2026-12-01" }), null);
    assert.deepEqual(assertNewEstimate({ name: " Cedar switchgear ", client: "Northwind", bidDue: "2026-12-01" }), {
      name: "Cedar switchgear",
      client: "Northwind",
      bidDue: "2026-12-01",
    });
    assert.throws(() => assertNewEstimate({ name: "Cedar", client: "", bidDue: "2026-12-01" }), new RegExp(ESTIMATE_CREATE_REQUIRED));
  });

  it("lets a later save keep or clear a due date", () => {
    assert.equal(estimateDueForSave("2026-04-02", undefined), "2026-04-02");
    assert.equal(estimateDueForSave(null, undefined), null);
    assert.equal(estimateDueForSave("2026-04-02", ""), null);
    assert.equal(estimateDueForSave(null, "2026-08-19"), "2026-08-19");
    assert.throws(() => estimateDueForSave(null, "nope"), /real date/);
  });

  it("reads a driver date as a calendar day", () => {
    assert.equal(civilDate(new Date(2026, 10, 18)), "2026-11-18");
    assert.equal(civilDate(new Date(Date.UTC(2026, 4, 1))), "2026-05-01");
    assert.equal(civilDate("2026-11-18T05:00:00.000Z"), "2026-11-18");
    assert.equal(civilDate(null), null);
    assert.equal(civilDate(""), null);
  });

  it("stores the date on the estimate and the contract form uses that column", () => {
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    const create = jobs.slice(jobs.indexOf("export const createJob"), jobs.indexOf("export const patchJob"));
    assert.match(create, /assertNewEstimate/);
    assert.match(create, /bid_due/);
    assert.match(jobs, /estimateDueForSave/);
    assert.match(jobs, /syncEstimateBidDue/);
    const screen = readFileSync(join(root, "src/components/new-estimate.tsx"), "utf8");
    const page = readFileSync(join(root, "src/routes/jobs.$ref.tsx"), "utf8");
    assert.match(screen, /This Estimate Due Date/);
    assert.match(screen, /estimate-due/);
    assert.match(page, /This Estimate Due Date/);
    assert.match(page, /bidIsHeld/);
    const store = readFileSync(join(root, "src/lib/contract-review-store.ts"), "utf8");
    assert.match(store, /projects set bid_due/);
    assert.match(store, /form\.bidDue = due/);
    const form = readFileSync(join(root, "src/components/contract-review-form.tsx"), "utf8");
    assert.match(form, /Bid due date/);
    assert.match(form, /Edit on the estimate/);
    assert.match(form, /disabled onChange=\{\(\) => undefined\}/);
    const mig = readFileSync(join(root, "migrations/0225_estimate_bid_due.sql"), "utf8");
    assert.match(mig, /add column if not exists bid_due date/);
    assert.match(mig, /0156 is reserved/);
    assert.doesNotMatch(mig, /0156_/);
  });
});

describe("estimate due date on the contract review", () => {
  it("shows the estimate date, copies it onto a new review, and still saves when it is empty", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key, user_id text not null, number text not null, name text not null default '',
        client text not null default '', status text not null default 'estimate', bid_state text,
        created_by text, bid_due date
      );
      create table estimate_revisions (
        id serial primary key, user_id text not null, project_id int not null, rev int not null,
        status text not null default 'published', published_by text
      );
      create table contract_reviews (
        id serial primary key, shop_id text not null, project_id int not null, revision_id int unique,
        status text not null default 'open', amount double precision not null default 0,
        eng_inhouse_hours double precision not null default 0, eng_onsite_hours double precision not null default 0,
        shop_hours double precision not null default 0, proposal_number text not null default '',
        project_name text not null default '', customer_name text not null default '',
        scope text not null default 'new_job', answers jsonb not null default '{}',
        bid_due date, engineering_on date, install_on date, shop_est_on date, credit_on date,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now()
      );
    `);
    await q(
      `insert into projects (id, user_id, number, name, client, status, bid_state, created_by, bid_due)
       values (1, 'shop-user', 'E-10', 'Cedar switchgear', 'Northwind', 'estimate', 'draft', 'writer', '2026-12-01')`,
    );
    await q(
      `insert into projects (id, user_id, number, name, client, status, created_by)
       values (2, 'shop-user', 'E-11', 'Older panel', 'Northwind', 'estimate', 'writer')`,
    );
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, published_by) values (1, 'shop-user', 1, 1, 'writer')`);
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, published_by) values (2, 'shop-user', 2, 1, 'writer')`);
    await q(
      `insert into contract_reviews (shop_id, project_id, revision_id, proposal_number, project_name, customer_name, bid_due)
       values ('shop-a', 1, 1, 'E-10', 'Cedar switchgear', 'Northwind', null)`,
    );
    await q(
      `insert into contract_reviews (shop_id, project_id, revision_id, proposal_number, project_name, customer_name, bid_due)
       values ('shop-a', 2, 2, 'E-11', 'Older panel', 'Northwind', '2026-03-01')`,
    );

    const shown = await loadProjectReview(q, "shop-a", 1);
    assert.equal(shown?.bidDue, "2026-12-01");
    const blank = await loadProjectReview(q, "shop-a", 2);
    assert.equal(blank?.bidDue, null);

    const saved = await saveReviewAnswers(q, "shop-a", 1, {
      answers: {},
      bidDue: "2026-12-15",
      engineeringOn: null,
      installOn: null,
      shopEstOn: null,
      creditOn: null,
    });
    assert.equal(saved.bidDue, "2026-12-01");
    const project = await q<{ bid_due: string }>(`select bid_due::text as bid_due from projects where id = 1`);
    assert.equal(String(project[0].bid_due).slice(0, 10), "2026-12-01");
    const published = await q<{ bid_due: string | null }>(`select bid_due::text as bid_due from contract_reviews where revision_id = 1`);
    assert.equal(published[0].bid_due, null);

    const stillOpen = await saveReviewAnswers(q, "shop-a", 2, {
      answers: {},
      bidDue: null,
      engineeringOn: null,
      installOn: null,
      shopEstOn: null,
      creditOn: null,
    });
    assert.equal(stillOpen.bidDue, null);

    await syncEstimateBidDue(q, 1, "2026-12-15");
    const edited = await loadProjectReview(q, "shop-a", 1);
    assert.equal(edited?.bidDue, "2026-12-15");
    await q(`insert into estimate_revisions (id, user_id, project_id, rev) values (3, 'shop-user', 1, 2)`);
    await openContractReview(q, {
      shopId: "shop-a",
      projectId: 1,
      revisionId: 3,
      status: "estimate",
      bidState: "draft",
      amount: 1000,
      proposalNumber: "E-10",
      projectName: "Cedar switchgear",
      customerName: "Northwind",
      lines: [],
    });
    const copied = await q<{ bid_due: string }>(`select bid_due::text as bid_due from contract_reviews where revision_id = 3`);
    assert.equal(String(copied[0].bid_due).slice(0, 10), "2026-12-15");
  });

  it("copies an existing review date onto the estimate once", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (id serial primary key, name text not null default '');
      create table contract_reviews (id serial primary key, project_id int not null, bid_due date);
      insert into projects (id, name) values (1, 'Panel'), (2, 'Empty');
      insert into contract_reviews (project_id, bid_due) values (1, '2026-04-01'), (1, '2026-06-15');
    `);
    const sql = readFileSync(join(root, "migrations/0225_estimate_bid_due.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const rows = await q<{ id: number; bid_due: string | null }>(`select id, bid_due::text as bid_due from projects order by id`);
    assert.equal(String(rows[0].bid_due).slice(0, 10), "2026-06-15");
    assert.equal(rows[1].bid_due, null);
  });
});
