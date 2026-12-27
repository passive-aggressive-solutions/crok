import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { exactReviewHours, reviewHours, roundReviewHours } from "./contract-review-core.ts";
import {
  loadProjectReview,
  openContractReview,
  saveReviewAnswers,
  seedWorkingContractReview,
  type ReviewLive,
} from "./contract-review-store.ts";
import { money } from "./money.ts";

const root = join(import.meta.dirname, "../..");

const answers = {
  estimating: { choice: "with_changes" as const, comment: "Keep the feeder note" },
  eng_inhouse: { choice: "as_is" as const, comment: "" },
};

const floatLines = [{ qty: 1, engHours: 0.1, engOtHours: 0.2, shopHours: 1.25 }];

function live(over: Partial<ReviewLive> = {}): ReviewLive {
  return {
    status: "estimate",
    bidState: "draft",
    amount: 1000.005,
    proposalNumber: "E-20",
    projectName: "Panel",
    customerName: "Sample customer",
    scopeText: "Feeders",
    bidDue: "2026-06-01",
    lines: floatLines,
    ...over,
  };
}

async function db() {
  const { PGlite } = await import("@electric-sql/pglite");
  const database = new PGlite();
  const q = async <T>(text: string, params: unknown[] = []) => (await database.query<T>(text, params)).rows;
  await database.exec(`
    create table projects (
      id serial primary key, user_id text not null, number text not null, name text not null default '',
      client text not null default '', description text not null default '', status text not null default 'estimate',
      bid_state text, bid_due date, created_by text
    );
    create table estimate_revisions (
      id serial primary key, user_id text not null, project_id int not null, rev int not null,
      status text not null default 'published', published_by text, baseline double precision not null default 0
    );
    create table line_items (
      id serial primary key, project_id int not null, qty double precision not null default 1,
      eng_hours double precision not null default 0, eng_ot_hours double precision not null default 0,
      su_db_hours double precision not null default 0, su_db_ot_hours double precision not null default 0,
      shop_hours double precision not null default 0, shop_wire_hours double precision not null default 0
    );
    create table contract_reviews (
      id serial primary key, shop_id text not null, project_id int not null, revision_id int unique,
      status text not null default 'open', amount double precision not null default 0,
      eng_inhouse_hours double precision not null default 0, eng_onsite_hours double precision not null default 0,
      shop_hours double precision not null default 0, proposal_number text not null default '',
      project_name text not null default '', customer_name text not null default '',
      scope text not null default 'new_job', scope_text text not null default '',
      answers jsonb not null default '{}', bid_due date, engineering_on date, install_on date,
      shop_est_on date, credit_on date, created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint contract_reviews_scope_chk check (scope = 'new_job')
    );
    create unique index contract_reviews_working_uidx on contract_reviews (project_id) where revision_id is null;
  `);
  return { q };
}

describe("contract form follows the working revision", () => {
  it("an editable revision inherits updated values and keeps reviewer answers", async () => {
    const { q } = await db();
    await q(
      `insert into projects (id, user_id, number, name, client, description, status, bid_state, bid_due)
       values (1, 'shop-user', 'E-20', 'Panel', 'Sample customer', 'Feeders', 'estimate', 'draft', '2026-06-01')`,
    );
    await q(`insert into line_items (project_id, qty, eng_hours, eng_ot_hours, shop_hours) values (1, 1, 0.1, 0.2, 1.25)`);

    const saved = await saveReviewAnswers(
      q,
      "shop-a",
      1,
      { answers, bidDue: "2026-01-01", engineeringOn: "2026-05-01", installOn: null, shopEstOn: null, creditOn: null },
      live(),
    );
    assert.equal(saved.working, true);
    assert.equal(saved.frozen, false);
    assert.equal(saved.amount, money(1000.005));
    assert.equal(saved.projectName, "Panel");
    assert.equal(saved.scopeText, "Feeders");
    assert.equal(saved.answers.estimating?.comment, "Keep the feeder note");
    assert.equal(saved.engineeringOn, "2026-05-01");
    assert.equal(saved.bidDue, "2026-06-01");

    await q(
      `update projects set name = 'Panel B', client = 'Sample mill', description = 'Gear only', number = 'E-21', bid_due = '2026-07-01' where id = 1`,
    );
    await q(`update line_items set shop_hours = 4, eng_hours = 2 where project_id = 1`);
    const next = live({
      amount: 2500.5,
      proposalNumber: "E-21",
      projectName: "Panel B",
      customerName: "Sample mill",
      scopeText: "Gear only",
      bidDue: "2026-07-01",
      lines: [{ qty: 1, engHours: 2, engOtHours: 0.2, shopHours: 4 }],
    });
    const shown = await loadProjectReview(q, "shop-a", 1, "", next);
    assert.equal(shown?.amount, 2500.5);
    assert.equal(shown?.projectName, "Panel B");
    assert.equal(shown?.customerName, "Sample mill");
    assert.equal(shown?.proposalNumber, "E-21");
    assert.equal(shown?.scopeText, "Gear only");
    assert.equal(shown?.bidDue, "2026-07-01");
    assert.equal(shown?.engInhouseHours, reviewHours(next.lines).engInhouse);
    assert.equal(shown?.shopHours, reviewHours(next.lines).shop);
    assert.equal(shown?.answers.estimating?.choice, "with_changes");
    assert.equal(shown?.answers.estimating?.comment, "Keep the feeder note");
    assert.equal(shown?.answers.eng_inhouse?.choice, "as_is");
    assert.equal(shown?.engineeringOn, "2026-05-01");

    const stored = await q<{ amount: number; project_name: string; answers: { estimating?: { comment?: string } } }>(
      `select amount, project_name, answers from contract_reviews where project_id = 1 and revision_id is null`,
    );
    assert.equal(stored[0].answers.estimating?.comment, "Keep the feeder note");
    assert.equal(shown?.projectName, "Panel B");
    assert.notEqual(stored[0].project_name, shown?.projectName);
  });

  it("publish freezes the snapshot, and a new revision carries the answers", async () => {
    const { q } = await db();
    await q(
      `insert into projects (id, user_id, number, name, client, description, status, bid_state, bid_due)
       values (1, 'shop-user', 'E-21', 'Panel B', 'Sample mill', 'Gear only', 'estimate', 'draft', '2026-07-01')`,
    );
    await q(`insert into line_items (project_id, qty, eng_hours, eng_ot_hours, shop_hours) values (1, 1, 0.1, 0.2, 1.25)`);
    await saveReviewAnswers(
      q,
      "shop-a",
      1,
      { answers, bidDue: null, engineeringOn: "2026-05-01", installOn: "2026-08-01", shopEstOn: null, creditOn: null },
      live({ amount: 2500.5, proposalNumber: "E-21", projectName: "Panel B", customerName: "Sample mill", scopeText: "Gear only", bidDue: "2026-07-01" }),
    );
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, baseline) values (7, 'shop-user', 1, 1, 2500.5)`);
    await openContractReview(q, {
      shopId: "shop-a",
      projectId: 1,
      revisionId: 7,
      status: "estimate",
      bidState: "draft",
      amount: 2500.5,
      proposalNumber: "E-21",
      projectName: "Panel B",
      customerName: "Sample mill",
      scopeText: "Gear only",
      lines: floatLines,
    });

    const frozenRow = await q<{
      amount: number;
      eng_inhouse_hours: number;
      shop_hours: number;
      project_name: string;
      scope_text: string;
      bid_due: string;
      answers: { estimating?: { comment?: string } };
      engineering_on: string;
    }>(
      `select amount, eng_inhouse_hours, shop_hours, project_name, scope_text, bid_due::text as bid_due, answers, engineering_on::text as engineering_on
         from contract_reviews where revision_id = 7`,
    );
    assert.equal(Number(frozenRow[0].amount), 2500.5);
    assert.equal(Number(frozenRow[0].eng_inhouse_hours), exactReviewHours(floatLines).engInhouse);
    assert.notEqual(Number(frozenRow[0].eng_inhouse_hours), roundReviewHours(exactReviewHours(floatLines).engInhouse));
    assert.equal(Number(frozenRow[0].shop_hours), 1.25);
    assert.equal(frozenRow[0].project_name, "Panel B");
    assert.equal(frozenRow[0].scope_text, "Gear only");
    assert.equal(String(frozenRow[0].bid_due).slice(0, 10), "2026-07-01");
    assert.equal(frozenRow[0].answers.estimating?.comment, "Keep the feeder note");
    assert.equal(String(frozenRow[0].engineering_on).slice(0, 10), "2026-05-01");

    await q(
      `update projects
          set bid_state = 'published', name = 'Renamed', client = 'Other mill', description = 'Different scope',
              number = 'E-99', bid_due = '2026-12-31'
        where id = 1`,
    );
    await q(`update line_items set eng_hours = 9, eng_ot_hours = 9, shop_hours = 9 where project_id = 1`);
    const published = await loadProjectReview(q, "shop-a", 1);
    assert.equal(published?.frozen, true);
    assert.equal(published?.working, false);
    assert.equal(published?.amount, 2500.5);
    assert.equal(published?.projectName, "Panel B");
    assert.equal(published?.customerName, "Sample mill");
    assert.equal(published?.proposalNumber, "E-21");
    assert.equal(published?.scopeText, "Gear only");
    assert.equal(published?.bidDue, "2026-07-01");
    assert.equal(published?.engInhouseHours, reviewHours(floatLines).engInhouse);
    assert.equal(published?.shopHours, reviewHours(floatLines).shop);
    assert.equal(published?.answers.estimating?.comment, "Keep the feeder note");
    await assert.rejects(
      saveReviewAnswers(q, "shop-a", 1, {
        answers,
        bidDue: null,
        engineeringOn: "2026-05-02",
        installOn: null,
        shopEstOn: null,
        creditOn: null,
      }),
      /frozen/,
    );
    const still = await q<{ project_name: string; engineering_on: string; amount: number }>(
      `select project_name, engineering_on::text as engineering_on, amount from contract_reviews where revision_id = 7`,
    );
    assert.equal(still[0].project_name, "Panel B");
    assert.equal(String(still[0].engineering_on).slice(0, 10), "2026-05-01");
    assert.equal(Number(still[0].amount), 2500.5);

    await q(
      `update projects
          set bid_state = 'draft', name = 'Panel C', client = 'Sample yard', description = 'Added gear',
              number = 'E-22', bid_due = '2026-09-15'
        where id = 1`,
    );
    await q(`update line_items set qty = 2, eng_hours = 1, eng_ot_hours = 0, shop_hours = 3 where project_id = 1`);
    await seedWorkingContractReview(q, "shop-a", 1);
    const opened = await loadProjectReview(q, "shop-a", 1);
    assert.equal(opened?.working, true);
    assert.equal(opened?.frozen, false);
    assert.equal(opened?.projectName, "Panel C");
    assert.equal(opened?.customerName, "Sample yard");
    assert.equal(opened?.proposalNumber, "E-22");
    assert.equal(opened?.scopeText, "Added gear");
    assert.equal(opened?.bidDue, "2026-09-15");
    assert.equal(opened?.engInhouseHours, reviewHours([{ qty: 2, engHours: 1 }]).engInhouse);
    assert.equal(opened?.shopHours, reviewHours([{ qty: 2, shopHours: 3 }]).shop);
    assert.equal(opened?.answers.estimating?.choice, "with_changes");
    assert.equal(opened?.answers.estimating?.comment, "Keep the feeder note");
    assert.equal(opened?.engineeringOn, "2026-05-01");
    assert.equal(opened?.installOn, "2026-08-01");
    const untouched = await q<{ project_name: string; scope_text: string; amount: number }>(
      `select project_name, scope_text, amount from contract_reviews where revision_id = 7`,
    );
    assert.equal(untouched[0].project_name, "Panel B");
    assert.equal(untouched[0].scope_text, "Gear only");
    assert.equal(Number(untouched[0].amount), 2500.5);
  });

  it("backfill copies reviewer answers for a draft and leaves published snapshots", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const database = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await database.query<T>(text, params)).rows;
    await database.exec(`
      create table projects (
        id serial primary key, status text not null default 'estimate', bid_state text
      );
      create table estimate_revisions (
        id serial primary key, project_id int not null, rev int not null
      );
      create table contract_reviews (
        id serial primary key, shop_id text not null, project_id int not null, revision_id int not null unique,
        status text not null default 'open', amount double precision not null default 0,
        project_name text not null default '', answers jsonb not null default '{}',
        engineering_on date, install_on date, shop_est_on date, credit_on date
      );
    `);
    await q(`insert into projects (id, status, bid_state) values (1, 'estimate', 'draft'), (2, 'estimate', 'published')`);
    await q(`insert into estimate_revisions (id, project_id, rev) values (1, 1, 1), (2, 2, 1)`);
    await q(
      `insert into contract_reviews (shop_id, project_id, revision_id, amount, project_name, answers, engineering_on)
       values ('shop-a', 1, 1, 1800.25, 'Panel', $1::jsonb, '2026-05-01'),
              ('shop-a', 2, 2, 900, 'Published panel', $1::jsonb, '2026-04-01')`,
      [JSON.stringify(answers)],
    );
    const sql = readFileSync(join(root, "migrations/0237_contract_review_working.sql"), "utf8");
    await database.exec(sql);
    await database.exec(sql);
    const published = await q<{ amount: number; project_name: string }>(
      `select amount, project_name from contract_reviews where revision_id is not null order by project_id`,
    );
    assert.equal(Number(published[0].amount), 1800.25);
    assert.equal(published[0].project_name, "Panel");
    assert.equal(Number(published[1].amount), 900);
    assert.equal(published[1].project_name, "Published panel");
    const working = await q<{ project_id: number; amount: number; answers: { estimating?: { comment?: string } }; engineering_on: string }>(
      `select project_id, amount, answers, engineering_on::text as engineering_on
         from contract_reviews where revision_id is null order by project_id`,
    );
    assert.equal(working.length, 1);
    assert.equal(Number(working[0].project_id), 1);
    assert.equal(Number(working[0].amount), 0);
    assert.equal(working[0].answers.estimating?.comment, "Keep the feeder note");
    assert.equal(String(working[0].engineering_on).slice(0, 10), "2026-05-01");
  });

  it("the screen reads with view access and edits only the working copy", () => {
    const server = readFileSync(join(root, "src/lib/contract-review.ts"), "utf8");
    const form = readFileSync(join(root, "src/components/contract-review-form.tsx"), "utf8");
    const get = server.slice(server.indexOf("export const getContractReview"), server.indexOf("export const saveContractReviewForm"));
    const save = server.slice(server.indexOf("export const saveContractReviewForm"), server.indexOf("export const requestContractSignature"));
    assert.match(get, /jobViewMiddleware/);
    assert.match(get, /estimateCanEdit/);
    assert.match(get, /liveFromJob\(job\)/);
    assert.match(server, /amount: job\.totals\.baseline/);
    assert.match(save, /jobEditMiddleware/);
    assert.match(save, /The contract form is frozen/);
    assert.match(form, /scopeText/);
    assert.match(form, /review\.frozen/);
    assert.match(form, /liveKey\(job\)/);
    assert.doesNotMatch(form, /<dd>New job<\/dd>/);
  });
});
