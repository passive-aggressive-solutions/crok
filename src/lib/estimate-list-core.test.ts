import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  estimateStatusRank,
  isEstimateSort,
  isProposalStatus,
  proposalListStatus,
  readProjectList,
  sortEstimates,
} from "./estimate-list-core.ts";

const rows = [
  { number: "000003-2026", status: "estimate", year: 2026, createdAt: "2026-03-01T00:00:00.000Z" },
  { number: "000001-2026", status: "won", year: 2026, createdAt: "2026-01-01T00:00:00.000Z" },
  { number: "000002-2026", status: "lost", year: 2026, createdAt: "2026-02-01T00:00:00.000Z" },
  { number: "000004-2025", status: "active", year: 2025, createdAt: "2025-12-01T00:00:00.000Z" },
  { number: "000005-2026", status: "closed", year: 2026, createdAt: "2026-04-01T00:00:00.000Z" },
];

describe("estimate list sort", () => {
  it("orders status won, then lost, then estimate, then the other job statuses", () => {
    assert.deepEqual(estimateStatusRank("won"), 0);
    assert.deepEqual(estimateStatusRank("lost"), 1);
    assert.deepEqual(estimateStatusRank("estimate"), 2);
    assert.deepEqual(
      sortEstimates(rows, "status").map((r) => r.status),
      ["won", "lost", "estimate", "active", "closed"],
    );
  });

  it("sorts by date newest or oldest, and falls back to year and number", () => {
    assert.deepEqual(
      sortEstimates(rows, "date-desc").map((r) => r.number),
      ["000005-2026", "000003-2026", "000002-2026", "000001-2026", "000004-2025"],
    );
    assert.deepEqual(sortEstimates(rows, "date-asc").map((r) => r.number)[0], "000004-2025");
    const tied = [
      { number: "000002-2026", status: "estimate", year: 2026, createdAt: "" },
      { number: "000010-2026", status: "estimate", year: 2026, createdAt: "" },
      { number: "000001-2025", status: "estimate", year: 2025, createdAt: "" },
    ];
    assert.deepEqual(
      sortEstimates(tied, "date-desc").map((r) => r.number),
      ["000010-2026", "000002-2026", "000001-2025"],
    );
  });

  it("accepts only the three sort ids", () => {
    assert.equal(isEstimateSort("date-desc"), true);
    assert.equal(isEstimateSort("status"), true);
    assert.equal(isEstimateSort("name"), false);
  });

  it("labels an accepted proposal as won and leaves the job status alone", () => {
    assert.equal(isProposalStatus("estimate"), true);
    assert.equal(isProposalStatus(""), true);
    assert.equal(isProposalStatus("won"), false);
    assert.equal(proposalListStatus({ status: "estimate", bidState: "accepted" }), "won");
    assert.equal(proposalListStatus({ status: "estimate", bidState: "published" }), "estimate");
    assert.equal(proposalListStatus({ status: "estimate", bidState: "draft" }), "estimate");
    assert.equal(proposalListStatus({ status: "won", bidState: "draft" }), "won");
    assert.equal(proposalListStatus({ status: "active" }), "active");
  });
});

type Listed = {
  user_id: string;
  number: string;
  name: string;
  status: string;
  bid_state: string;
  estimate_number: string | null;
  revised_from: number | null;
  year: number;
};

describe("won proposal stays on the estimates list", () => {
  let q: <T>(text: string, params?: unknown[]) => Promise<T[]>;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        year int,
        seq int,
        number text not null,
        estimate_number text,
        name text not null default '',
        client text not null default '',
        status text not null default 'estimate',
        bid_state text not null default 'draft',
        revised_from int,
        pm_owner text not null default ''
      );
      create table estimate_revisions (
        id serial primary key,
        project_id int not null,
        rev int not null,
        status text not null
      );
      insert into projects (user_id, year, seq, number, name, client, status, bid_state, pm_owner)
      values
        ('harbor', 2026, 140, '2026-00140', 'Data Connection', 'Pine', 'estimate', 'accepted', 'Harper'),
        ('harbor', 2026, 139, '2026-00139', 'Older bid', 'Pine', 'estimate', 'published', 'Harper'),
        ('other', 2026, 1, '2026-00001', 'Other bid', 'Away', 'estimate', 'accepted', 'Zed');
      insert into projects (user_id, year, seq, number, name, client, status, bid_state, revised_from, pm_owner)
      values (
        'harbor', 2026, 141, '2026-00141', 'Data Connection rev', 'Pine', 'estimate', 'draft',
        (select id from projects where number = '2026-00140' and user_id = 'harbor'),
        'Harper'
      );
      insert into projects (user_id, year, seq, number, estimate_number, name, client, status, bid_state, pm_owner)
      values
        ('harbor', 2026, 41, '000041-2026', '2026-00140', 'Data Connection', 'Pine', 'won', 'draft', 'Harper'),
        ('harbor', 2026, 42, '000042-2026', null, 'Active floor', 'Pine', 'active', 'draft', 'Harper'),
        ('other', 2026, 9, '000009-2026', '2026-00001', 'Other job', 'Away', 'won', 'draft', 'Zed');
      insert into estimate_revisions (project_id, rev, status)
      select id, rev, status
      from (
        select id, 1 as rev, 'published' as status from projects where number = '2026-00140' and user_id = 'harbor'
        union all
        select id, 2, 'purchased' from projects where number = '2026-00140' and user_id = 'harbor'
      ) revs;
    `);
  });

  it("lists the won proposal once, with its revision, and keeps the job on jobs", async () => {
    const proposals = await readProjectList<Listed>(q, {
      userId: "harbor",
      statuses: ["estimate"],
      like: null,
      limit: 50,
    });
    const numbers = proposals.map((row) => row.number);
    assert.deepEqual(numbers.sort(), ["2026-00139", "2026-00140", "2026-00141"]);
    assert.equal(numbers.filter((number) => number === "2026-00140").length, 1);
    assert.equal(numbers.includes("000041-2026"), false);
    assert.equal(numbers.includes("000042-2026"), false);
    assert.equal(numbers.includes("2026-00001"), false);

    const won = proposals.find((row) => row.number === "2026-00140");
    assert.ok(won);
    assert.equal(won.status, "estimate");
    assert.equal(proposalListStatus({ status: won.status, bidState: won.bid_state }), "won");
    const revision = proposals.find((row) => row.number === "2026-00141");
    assert.ok(revision);
    assert.ok(Number(revision.revised_from) > 0);
    assert.equal(proposalListStatus({ status: revision.status, bidState: revision.bid_state }), "estimate");

    const ranked = sortEstimates(
      proposals.map((row) => ({
        number: row.number,
        year: row.year,
        createdAt: "",
        status: proposalListStatus({ status: row.status, bidState: row.bid_state }),
      })),
      "status",
    );
    assert.equal(ranked[0]?.number, "2026-00140");

    const revs = await q<{ rev: number; status: string }>(
      `select rev, status from estimate_revisions
        where project_id = (select id from projects where user_id = 'harbor' and number = '2026-00140')
        order by rev`,
    );
    assert.deepEqual(
      revs.map((row) => `${row.rev}:${row.status}`),
      ["1:published", "2:purchased"],
    );

    const jobs = await readProjectList<Listed>(q, {
      userId: "harbor",
      statuses: ["won", "active"],
      like: null,
      limit: 50,
    });
    assert.deepEqual(jobs.map((row) => row.number).sort(), ["000041-2026", "000042-2026"]);
    const job = jobs.find((row) => row.number === "000041-2026");
    assert.equal(job?.estimate_number, "2026-00140");
    assert.equal(job?.status, "won");

    const foundProposal = await readProjectList<Listed>(q, {
      userId: "harbor",
      statuses: ["estimate"],
      like: "%00140%",
      limit: 20,
    });
    assert.deepEqual(foundProposal.map((row) => row.number), ["2026-00140"]);
    const foundJob = await readProjectList<Listed>(q, {
      userId: "harbor",
      statuses: ["won", "active"],
      like: "%00140%",
      limit: 20,
    });
    assert.deepEqual(foundJob.map((row) => row.number), ["000041-2026"]);

    const other = await readProjectList<Listed>(q, {
      userId: "other",
      statuses: ["estimate"],
      like: null,
      limit: 50,
    });
    assert.deepEqual(other.map((row) => row.number), ["2026-00001"]);
    const otherJobs = await readProjectList<Listed>(q, {
      userId: "other",
      statuses: ["won", "active"],
      like: null,
      limit: 50,
    });
    assert.deepEqual(otherJobs.map((row) => row.number), ["000009-2026"]);
  });

  it("wires the estimates screen, the from-estimate link, and a locked open", () => {
    const root = join(import.meta.dirname, "..");
    const estimates = readFileSync(join(root, "routes/estimates.tsx"), "utf8");
    const list = readFileSync(join(root, "components/job-list.tsx"), "utf8");
    const page = readFileSync(join(root, "routes/jobs.$ref.tsx"), "utf8");
    const jobs = readFileSync(join(import.meta.dirname, "jobs.ts"), "utf8");
    assert.match(estimates, /status: "estimate"/);
    assert.doesNotMatch(estimates, /status: "all"/);
    assert.match(estimates, /isProposalStatus/);
    assert.match(list, /data-testid="from-estimate"/);
    assert.match(list, /from estimate \{job\.estimateNumber\}/);
    assert.match(list, /aria-label=\{lockLabel\(job\.bidState\)\}/);
    assert.match(list, /proposalListStatus/);
    assert.match(page, /from estimate \{job\.estimateNumber\}/);
    assert.match(page, /data-testid="from-estimate"/);
    const load = jobs.slice(jobs.indexOf("async function loadJob"), jobs.indexOf("async function clientNameMap"));
    const imported = load.indexOf("importLinesForProject");
    const caught = load.indexOf("instanceof EstimateLockError");
    assert.ok(imported > 0 && caught > imported);
  });
});
