import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CONTRACT_REVIEW_PDF_NAME, REVIEW_ROWS, type ReviewAnswers } from "./contract-review-core.ts";
import { contractReviewPdf } from "./contract-review-file.ts";
import { fileContractReviewOnJob, noteContractReviewInCrm, storeContractReviewPdf } from "./contract-review-file.ts";
import { reviewHeader, voidProjectSignatures } from "./contract-review-store.ts";
import { proposalCompanyName } from "./proposal-layout-core.ts";
import type { Query } from "./approvals-settings.ts";

const root = join(import.meta.dirname, "..", "..");

const answered = (): ReviewAnswers => Object.fromEntries(REVIEW_ROWS.map((row) => [row.key, { choice: "as_is", comment: "" }]));

function pdfText(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("latin1");
}

describe("contract review pdf", () => {
  it("writes the shop's form locally and does not name a zone", () => {
    const bytes = contractReviewPdf({
      companyName: "Sample Shop",
      manualLabel: "Shop forms",
      documentLabel: "Review sheet",
      approvedBy: "Sample desk",
      revisionOn: "2026-03-01",
      proposalNumber: "000140-2026",
      projectName: "Panel",
      customerName: "Sample customer",
      amount: 125000,
      createdAt: "2026-11-14T15:04:00.000Z",
      engInhouseHours: 678.6674999999998,
      engOnsiteHours: 8,
      shopHours: 8.5,
      answers: {
        ...answered(),
        estimating: { choice: "with_changes", comment: "Move the feeder. ".repeat(220) },
      },
      bidDue: "2026-12-01",
      engineeringOn: null,
      installOn: null,
      shopEstOn: null,
      creditOn: null,
      signatures: [
        { slot: "sig1", roleLabel: "Chief estimator", signedAt: "2026-11-14T16:00:00.000Z" },
        { slot: "external", roleLabel: "President", signedAt: "2026-11-14T17:00:00.000Z" },
      ],
    });
    const text = pdfText(bytes);
    assert.match(text, /^%PDF-1\.4/);
    assert.match(text, /%%EOF/);
    assert.match(text, /Sample Shop/);
    assert.match(text, /Shop forms/);
    assert.match(text, /Review sheet/);
    assert.match(text, /Approved by Sample desk/);
    assert.match(text, /000140-2026/);
    assert.match(text, /\$125,000\.00/);
    assert.match(text, /Feasible with changes/);
    assert.match(text, /Move the feeder/);
    assert.match(text, /Signature 1: Chief estimator/);
    assert.match(text, /Parent company approval: President/);
    assert.match(text, /Engineering in-house hours 678\.67/);
    assert.doesNotMatch(text, /678\.6674999999998/);
    assert.match(text, /Manufacturing hours 8\.5/);
    assert.match(text, /\/Count 2/);
    assert.doesNotMatch(text, /UTC/);
    assert.doesNotMatch(text, /Harbor/);
    assert.doesNotMatch(text, /BOSS/);
  });
});

describe("contract review company name", () => {
  it("uses the proposal's issuing company even when the shop id differs", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`create table company (id int primary key, name text not null default '', shop_id text not null default '')`);
    await q(`insert into company (id, name, shop_id) values (1, 'Cedar Lane Fabrication', 'other-desk')`);
    const named = await reviewHeader(q, "north-desk");
    assert.equal(named.companyName, "Cedar Lane Fabrication");
    assert.equal(named.companyName, proposalCompanyName({ name: "Cedar Lane Fabrication", shopId: "other-desk" }));
    await q(`update company set name = '', shop_id = 'pine-yard' where id = 1`);
    const shopOnly = await reviewHeader(q, "north-desk");
    assert.equal(shopOnly.companyName, proposalCompanyName({ name: "", shopId: "pine-yard" }));
    await q(`update company set name = '  ', shop_id = '' where id = 1`);
    const blank = await reviewHeader(q, "north-desk");
    assert.equal(blank.companyName, "");
    assert.equal(blank.documentLabel, "Contract Form");
  });
});

describe("contract review file and crm", () => {
  it("files the pdf on the estimate, copies it into the job folder, and notes the opportunity", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key, user_id text not null, number text not null, name text not null default '',
        client text not null default '', status text not null default 'estimate', created_by text, crm_account_id uuid
      );
      create table estimate_revisions (
        id serial primary key, project_id int not null, rev int not null, status text not null default 'published',
        published_by text
      );
      create table employees (
        id serial primary key, shop_id text not null, user_id text not null, role text not null, active boolean not null default true
      );
      create table company (id int primary key, name text not null default '', shop_id text not null default '');
      create table contract_review_settings (
        shop_id text primary key, required boolean not null default true,
        folder_name text not null default 'Contract Review Form',
        manual_label text not null default 'Forms', document_label text not null default 'Contract Form',
        approved_by text not null default '', revision_on date, print_logo_id int
      );
      create table contract_reviews (
        id serial primary key, shop_id text not null, project_id int not null, revision_id int not null unique,
        status text not null default 'open', amount double precision not null default 0,
        eng_inhouse_hours double precision not null default 0, eng_onsite_hours double precision not null default 0,
        shop_hours double precision not null default 0, proposal_number text not null default '',
        project_name text not null default '', customer_name text not null default '',
        scope text not null default 'new_job', answers jsonb not null default '{}',
        created_at timestamptz not null default now()
      );
      create table contract_review_signatures (
        id serial primary key, review_id int not null, slot text not null, user_id text not null,
        role_slug text not null default '', role_label text not null default '', rank integer,
        signed_at timestamptz not null default now(), voided_at timestamptz, voided_reason text not null default ''
      );
      create table attachments (
        id serial primary key, user_id text not null, project_id int not null, filename text not null,
        content_type text not null default 'application/octet-stream', size int not null default 0,
        is_text boolean not null default false, data bytea
      );
      create table field_jobs (
        id serial primary key, user_id text not null, shop_id text not null, number text not null
      );
      create table field_folders (
        id serial primary key, job_id int not null, name text not null, locked boolean not null default false,
        parent_id int, deleted_at timestamptz
      );
      create table field_files (
        id serial primary key, job_id int not null, folder_id int not null, filename text not null,
        body text not null default '', size int not null default 0, content_type text not null default 'text/plain',
        data bytea, created_by text not null default '', deleted_at timestamptz
      );
      create table crm_accounts (id uuid primary key default gen_random_uuid(), shop_id text not null, name text not null);
      create table crm_opportunities (
        id uuid primary key default gen_random_uuid(), shop_id text not null, account_id uuid not null,
        name text not null, amount double precision not null default 0, close_date date,
        job_number text not null default '', updated_at timestamptz not null default now()
      );
      create table crm_activities (
        id uuid primary key default gen_random_uuid(), shop_id text not null, account_id uuid not null,
        opportunity_id uuid, kind text not null, body text not null,
        author_user_id text not null, author_name text not null default ''
      );
    `);
    await q(`insert into company (id, name, shop_id) values (1, 'Sample Shop', 'north')`);
    await q(
      `insert into contract_review_settings (shop_id, folder_name, manual_label, document_label, approved_by)
       values ('north', 'Filed reviews', 'Shop forms', 'Review sheet', 'Sample desk')`,
    );
    const account = (await q<{ id: string }>(
      `insert into crm_accounts (shop_id, name) values ('north', 'Sample customer') returning id`,
    ))[0];
    await q(
      `insert into projects (id, user_id, number, name, client, crm_account_id)
       values (1, 'shop-user', '000140-2026', 'Panel', 'Sample customer', $1)`,
      [account.id],
    );
    await q(`insert into estimate_revisions (id, project_id, rev) values (1, 1, 1)`);
    await q(
      `insert into contract_reviews (
         shop_id, project_id, revision_id, amount, eng_inhouse_hours, eng_onsite_hours, shop_hours,
         proposal_number, project_name, customer_name, answers
       ) values ('north', 1, 1, 125000, 3, 8, 8.5, '000140-2026', 'Panel', 'Sample customer', '{}'::jsonb)`,
    );
    assert.equal(await storeContractReviewPdf(q, "north", 1, "ada"), false);
    await q(`update contract_reviews set answers = $1::jsonb where project_id = 1`, [JSON.stringify(answered())]);
    assert.equal(await storeContractReviewPdf(q, "north", 1, "ada"), true);
    assert.equal(await storeContractReviewPdf(q, "north", 1, "ada"), true);
    const files = await q<{ filename: string; hex: string; n: number }>(
      `select filename, encode(data, 'hex') as hex, count(*) over ()::int as n
         from attachments where project_id = 1 and filename = $1`,
      [CONTRACT_REVIEW_PDF_NAME],
    );
    assert.equal(files.length, 1);
    assert.match(Buffer.from(files[0].hex, "hex").toString("latin1"), /Sample Shop/);
    await q(`insert into attachments (user_id, project_id, filename, data) values ('shop-user', 1, 'notes.txt', decode('61', 'hex'))`);
    await voidProjectSignatures(q, 1, "reopened");
    const left = await q<{ filename: string }>(`select filename from attachments where project_id = 1 order by filename`);
    assert.deepEqual(left.map((row) => row.filename), ["notes.txt"]);
    await q(`update contract_reviews set answers = $1::jsonb where project_id = 1`, [JSON.stringify(answered())]);
    assert.equal(await storeContractReviewPdf(q, "north", 1, "ada"), true);
    await q(`insert into field_jobs (user_id, shop_id, number) values ('shop-user', 'north', '2026-0140')`);
    await fileContractReviewOnJob(q, { shopId: "north", estimateProjectId: 1, fieldJobNumber: "2026-0140", userId: "shop-user" });
    await fileContractReviewOnJob(q, { shopId: "north", estimateProjectId: 1, fieldJobNumber: "2026-0140", userId: "shop-user" });
    const folder = await q<{ name: string; locked: boolean | string }>(
      `select name, locked from field_folders where job_id = (select id from field_jobs where number = '2026-0140')`,
    );
    assert.equal(folder[0].name, "Filed reviews");
    assert.equal(folder[0].locked === true || folder[0].locked === "t", true);
    const filed = await q<{ filename: string; hex: string; n: number }>(
      `select filename, encode(data, 'hex') as hex, count(*) over ()::int as n from field_files`,
    );
    assert.equal(Number(filed[0].n), 1);
    assert.equal(filed[0].filename, CONTRACT_REVIEW_PDF_NAME);
    assert.match(Buffer.from(filed[0].hex, "hex").toString("latin1"), /000140-2026/);
    await q(
      `insert into crm_opportunities (shop_id, account_id, name, amount, job_number)
       values ('north', $1, 'Panel', 10, '000140-2026')`,
      [account.id],
    );
    const day = new Date(2026, 10, 14, 12, 0, 0);
    await noteContractReviewInCrm(q, { shopId: "north", projectId: 1, jobNumber: "2026-0140", actorUserId: "ada" }, day);
    const opp = await q<{ amount: number; close_date: string }>(
      `select amount, close_date::text as close_date from crm_opportunities where job_number = '000140-2026'`,
    );
    assert.equal(Number(opp[0].amount), 125000);
    assert.equal(String(opp[0].close_date).slice(0, 10), "2026-11-14");
    const note = await q<{ body: string; kind: string }>(`select kind, body from crm_activities`);
    assert.equal(note.length, 1);
    assert.equal(note[0].kind, "note");
    assert.match(note[0].body, /Contract review accepted for 000140-2026/);
    assert.match(note[0].body, /2026-0140/);
    assert.match(note[0].body, /\$125,000\.00/);
    assert.match(note[0].body, /2026-11-14/);
    await q(`insert into projects (id, user_id, number) values (2, 'shop-user', '000141-2026')`);
    await noteContractReviewInCrm(q, { shopId: "north", projectId: 2, jobNumber: "2026-0141", actorUserId: "ada" }, day);
    const notes = await q<{ n: number }>(`select count(*)::int as n from crm_activities`);
    assert.equal(Number(notes[0].n), 1);
    const accept = readFileSync(join(root, "src/lib/accept-estimate.ts"), "utf8");
    const revisions = readFileSync(join(root, "src/lib/revisions.ts"), "utf8");
    const server = readFileSync(join(root, "src/lib/contract-review.ts"), "utf8");
    assert.ok(accept.indexOf("storeContractReviewPdf(") < accept.indexOf("acceptInside("));
    assert.match(accept, /fileContractReviewOnJob\(/);
    assert.match(accept, /noteContractReviewInCrm\(/);
    assert.doesNotMatch(revisions, /do not block/);
    assert.match(revisions, /Accept waits on every signature/);
    const sign = server.slice(server.indexOf("export const signContractReview"), server.indexOf("export const listContractReviewQueue"));
    assert.ok(sign.indexOf("recordContractSignature(") < sign.indexOf("storeContractReviewPdf("));
  });
});
