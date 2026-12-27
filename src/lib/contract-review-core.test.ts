import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import type { SettingsActor } from "./approvals-settings.ts";
import {
  SEEDED_TIERS,
  canonicalRoleKey,
  cleanRank,
  cleanTiers,
  contractTierRecipients,
  ContractReviewError,
  defaultRankFor,
  eligibleSigners,
  formatReviewHours,
  maySignReview,
  reviewAcceptGate,
  reviewHours,
  reviewNoteOpen,
  roleListKey,
  roleMatchesKey,
  roleMeetsSlot,
  slotRankFloor,
  tierForAmount,
  tierProblems,
  type ReviewAnswers,
  type ReviewChoice,
  type SignerPerson,
} from "./contract-review-core.ts";
import {
  assertContractReview,
  gateForRevision,
  loadContractReview,
  openContractReview,
  publishedReviewRecipients,
  recordContractSignature,
  requestContractSigner,
  saveContractReview,
  saveReviewAnswers,
  slotsViewerCanSign,
  voidProjectSignatures,
} from "./contract-review-store.ts";

const root = join(import.meta.dirname, "..", "..");
const mig = readFileSync(join(root, "migrations", "0204_contract_review.sql"), "utf8");

function owner(shopId: string, extra: Partial<SettingsActor> = {}): SettingsActor {
  return {
    userId: "owner-1",
    shopId,
    role: "owner",
    isOwner: true,
    isDeveloper: false,
    platformDeveloper: false,
    ...extra,
  };
}

describe("contract review tiers", () => {
  it("keeps the seeded boundaries", () => {
    const at = (amount: number) => tierForAmount(SEEDED_TIERS, amount)?.sortOrder;
    assert.equal(at(0), 1);
    assert.equal(at(49999.99), 1);
    assert.equal(at(50000), 2);
    assert.equal(at(249999.99), 2);
    assert.equal(at(250000), 3);
    assert.equal(at(1000000), 3);
    assert.equal(at(1000000.01), 4);
    assert.equal(at(2000000), 4);
    assert.equal(at(2000000.01), 5);
    assert.equal(at(4500000), 5);
    assert.equal(at(4500000.01), 6);
    assert.equal(tierForAmount(SEEDED_TIERS, 4500000.01)?.external, true);
    assert.deepEqual(tierForAmount(SEEDED_TIERS, 50000)?.sig1Roles, [
      "chief_estimator",
      "engineering_supervisor",
      "branch_manager",
    ]);
    assert.deepEqual(tierForAmount(SEEDED_TIERS, 1000000)?.sig2Roles, [
      "business_manager",
      "chief_estimator",
      "director_of_operations",
    ]);
    assert.deepEqual(tierForAmount(SEEDED_TIERS, 2000000)?.sig2Roles, ["president"]);
    assert.equal(tierForAmount(SEEDED_TIERS, -1), null);
  });

  it("folds titles and leaves unlisted roles unranked", () => {
    assert.equal(defaultRankFor("owner", "Owner"), 100);
    assert.equal(defaultRankFor("admin", "Admin"), 100);
    assert.equal(defaultRankFor("president", "President"), 80);
    assert.equal(defaultRankFor("business-manager", "Business Manager"), 60);
    assert.equal(defaultRankFor("dir-of-operations", "Dir. of Operations"), 60);
    assert.equal(defaultRankFor("director_of_operations", "Director of Operations"), 60);
    assert.equal(canonicalRoleKey("Dir. of Operations"), "director_of_operations");
    assert.equal(defaultRankFor("chief_estimator", "Chief Estimator"), 40);
    assert.equal(defaultRankFor("eng-super", "Engineering Supervisor"), 40);
    assert.equal(roleListKey("eng-super", "Engineering Supervisor"), "engineering_supervisor");
    assert.equal(defaultRankFor("branch-manager", "Branch Manager"), 40);
    assert.equal(defaultRankFor("estimator", "Estimator"), 20);
    assert.equal(defaultRankFor("viewer", "Viewer"), null);
    assert.equal(defaultRankFor("it", "IT"), null);
    assert.equal(defaultRankFor("it_admin", "IT Admin"), null);
    assert.equal(defaultRankFor("developer", "Developer"), null);
    assert.equal(defaultRankFor("project-manager", "Project Manager"), null);
    assert.equal(roleMatchesKey("eng-super", "Engineering Supervisor", "engineering_supervisor"), true);
  });

  it("rejects a blank list, a shared amount, and two open tiers", () => {
    assert.ok(tierProblems(cleanTiers([])).length > 0);
    const shared = cleanTiers([
      { ceiling: 10, inclusive: false, sig1Roles: [], sig2Roles: [], external: false },
      { ceiling: 10, inclusive: true, sig1Roles: [], sig2Roles: [], external: false },
    ]);
    assert.match(tierProblems(shared).join(" "), /same amount/);
    const open = cleanTiers([
      { ceiling: null, inclusive: false, sig1Roles: [], sig2Roles: [], external: true },
      { ceiling: null, inclusive: false, sig1Roles: [], sig2Roles: [], external: false },
    ]);
    assert.equal(open.length, 2);
    assert.match(tierProblems(open).join(" "), /Only one tier/);
    assert.throws(() => cleanRank(1.5), ContractReviewError);
    assert.equal(cleanRank(""), null);
    assert.equal(cleanRank(40), 40);
  });
});

describe("migration 0204", () => {
  let q: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
  let exec: (sql: string) => Promise<unknown>;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    exec = (sql) => db.exec(sql);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table approval_settings (
        shop_id text primary key,
        enabled boolean not null default true,
        timesheets boolean not null default true,
        receipts boolean not null default true,
        estimates boolean not null default true
      );
      insert into approval_settings (shop_id, estimates) values ('*', true), ('north', true), ('south', false);
      create table shop_roles (
        shop_id text not null,
        slug text not null,
        label text not null,
        is_system boolean not null default false,
        defaults text not null default '{}',
        rank integer,
        primary key (shop_id, slug)
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text,
        role text
      );
      insert into employees (shop_id, user_id, role) values ('field-shop', 'person-1', 'viewer');
    `);
    const roles: [string, string, string, number | null][] = [
      ["north", "owner", "Owner", null],
      ["north", "admin", "Admin", null],
      ["north", "chief_estimator", "Chief Estimator", null],
      ["north", "estimator", "Estimator", null],
      ["north", "viewer", "Viewer", null],
      ["north", "it", "IT", null],
      ["north", "it_admin", "IT Admin", null],
      ["north", "developer", "Developer", null],
      ["north", "president", "President", 15],
      ["north", "business-manager", "Business Manager", null],
      ["north", "eng-super", "Engineering Supervisor", null],
      ["north", "branch-manager", "Branch Manager", null],
      ["north", "dir-of-operations", "Dir. of Operations", null],
      ["north", "project-manager", "Project Manager", null],
      ["north", "kept", "Kept", null],
      ["south", "estimator", "Estimator", null],
    ];
    for (const [shop, slug, label, rank] of roles) {
      await db.query(`insert into shop_roles (shop_id, slug, label) values ($1, $2, $3)`, [shop, slug, label]);
      if (rank != null) await db.query(`update shop_roles set rank = $3 where shop_id = $1 and slug = $2`, [shop, slug, rank]);
    }
    await db.exec(mig);
  });

  it("does not insert roles", () => {
    assert.doesNotMatch(mig, /insert\s+into\s+shop_roles/i);
  });

  it("ranks existing roles and leaves the rest", async () => {
    const rows = await q<{ slug: string; rank: number | null }>(
      `select slug, rank from shop_roles where shop_id = 'north' order by slug`,
    );
    const rank = Object.fromEntries(rows.map((row) => [row.slug, row.rank == null ? null : Number(row.rank)]));
    assert.equal(rank.owner, 100);
    assert.equal(rank.admin, 100);
    assert.equal(rank.president, 15);
    assert.equal(rank["business-manager"], 60);
    assert.equal(rank["eng-super"], 40);
    assert.equal(rank["branch-manager"], 40);
    assert.equal(rank["dir-of-operations"], 60);
    assert.equal(rank.chief_estimator, 40);
    assert.equal(rank.estimator, 20);
    assert.equal(rank.viewer, null);
    assert.equal(rank.it, null);
    assert.equal(rank.it_admin, null);
    assert.equal(rank.developer, null);
    assert.equal(rank["project-manager"], null);
    assert.equal(rank.kept, null);
    const presidents = await q<{ n: number }>(`select count(*)::int as n from shop_roles where lower(label) = 'president'`);
    assert.equal(presidents[0].n, 1);
  });

  it("seeds six tiers and copies the estimate switch", async () => {
    const shops = await q<{ shop_id: string; required: boolean }>(
      `select shop_id, required from contract_review_settings order by shop_id`,
    );
    const required = Object.fromEntries(shops.map((row) => [row.shop_id, row.required === true || row.required === ("t" as unknown)]));
    assert.equal(required["*"], true);
    assert.equal(required.north, true);
    assert.equal(required.south, false);
    assert.equal(required["field-shop"], true);
    for (const shopId of ["*", "north", "south", "field-shop"]) {
      const view = await loadContractReview(q, owner(shopId === "*" ? "north" : shopId, shopId === "north" ? {} : { platformDeveloper: shopId === "*" }));
      const tiers = shopId === "*"
        ? (await loadContractReview(q, owner("north", { platformDeveloper: true, isDeveloper: true }))).tiers
        : (await loadContractReview(q, owner(shopId))).tiers;
      assert.equal(tiers.length, 6, shopId);
      assert.deepEqual(
        tiers.map((tier) => [tier.ceiling, tier.inclusive, tier.external, tier.sig1Roles, tier.sig2Roles]),
        SEEDED_TIERS.map((tier) => [tier.ceiling, tier.inclusive, tier.external, tier.sig1Roles, tier.sig2Roles]),
      );
      assert.equal(view.ready, true);
    }
    const counts = await q<{ shop_id: string; n: number }>(
      `select shop_id, count(*)::int as n from contract_review_tiers group by shop_id`,
    );
    for (const row of counts) assert.equal(Number(row.n), 6);
  });

  it("is safe to run twice and does not put edits back", async () => {
    await q(`update contract_review_settings set required = false where shop_id = 'north'`);
    await q(`delete from contract_review_tiers where shop_id = 'north' and sort_order = 6`);
    await q(`update shop_roles set rank = 33 where shop_id = 'north' and slug = 'estimator'`);
    await q(`insert into shop_roles (shop_id, slug, label) values ('later', 'eng-super', 'Engineering Supervisor')`);
    await exec(mig);
    const required = await q<{ required: boolean }>(`select required from contract_review_settings where shop_id = 'north'`);
    assert.equal(required[0].required === true || required[0].required === ("t" as unknown), false);
    const northTiers = await q<{ n: number }>(`select count(*)::int as n from contract_review_tiers where shop_id = 'north'`);
    assert.equal(northTiers[0].n, 5);
    const estimator = await q<{ rank: number }>(`select rank from shop_roles where shop_id = 'north' and slug = 'estimator'`);
    assert.equal(Number(estimator[0].rank), 33);
    const later = await q<{ rank: number }>(`select rank from shop_roles where shop_id = 'later' and slug = 'eng-super'`);
    assert.equal(Number(later[0].rank), 40);
    const laterTiers = await q<{ n: number }>(`select count(*)::int as n from contract_review_tiers where shop_id = 'later'`);
    assert.equal(laterTiers[0].n, 6);
    const names = await q<{ n: number }>(`select count(*)::int as n from shop_roles`);
    assert.equal(names[0].n, 17);
  });
});

const answered = (choice: ReviewChoice = "as_is"): ReviewAnswers => ({
  estimating: { choice, comment: "" },
  eng_inhouse: { choice, comment: "" },
  eng_onsite: { choice, comment: "" },
  dates: { choice, comment: "" },
  shop: { choice, comment: "" },
  shop_schedule: { choice, comment: "" },
  credit: { choice, comment: "" },
});

describe("contract review accept gate", () => {
  const base = { required: true, tiers: SEEDED_TIERS, legacy: null as null, hasReview: true };
  it("lets a small review through with blank considerations and blocks not feasible", () => {
    assert.equal(reviewAcceptGate({ ...base, amount: 40000, answers: {} }).ok, true);
    assert.equal(reviewAcceptGate({ ...base, amount: 40000, answers: { estimating: { choice: "not_feasible", comment: "" } } }).ok, false);
    assert.equal(reviewAcceptGate({ ...base, amount: 50000, answers: {} }).ok, false);
    const waiting = reviewAcceptGate({ ...base, amount: 2000000, answers: answered() });
    assert.equal(waiting.ok, false);
    assert.match(waiting.reason, /Signature 1 is still required/);
    const same = reviewAcceptGate({
      ...base,
      amount: 2000000,
      answers: answered(),
      signatures: [
        { slot: "sig1", userId: "ada", voided: false },
        { slot: "sig2", userId: "ada", voided: false },
      ],
    });
    assert.match(same.reason, /different people/);
    const ready = reviewAcceptGate({
      ...base,
      amount: 2000000,
      answers: answered(),
      signatures: [
        { slot: "sig1", userId: "ada", voided: false },
        { slot: "sig2", userId: "lee", voided: true },
        { slot: "sig2", userId: "cam", voided: false },
      ],
    });
    assert.equal(ready.ok, true);
    const parent = reviewAcceptGate({ ...base, amount: 4500000.01, answers: answered() });
    assert.match(parent.reason, /Parent company approval/);
    assert.equal(
      reviewAcceptGate({
        ...base,
        amount: 4500000.01,
        answers: answered(),
        signatures: [{ slot: "external", userId: "ada", voided: false }],
      }).ok,
      true,
    );
  });
  it("keeps a legacy decision when there is no review", () => {
    assert.equal(reviewAcceptGate({ ...base, amount: 800000, answers: {}, hasReview: false, legacy: "approved" }).ok, true);
    assert.equal(reviewAcceptGate({ ...base, amount: 800000, answers: {}, hasReview: false, legacy: "rejected" }).ok, false);
    assert.equal(reviewAcceptGate({ ...base, required: false, amount: 800000, answers: {}, hasReview: false }).ok, true);
  });
  it("meets a slot by name or by a rank at or above the lowest listed role", () => {
    const listed = ["chief_estimator", "engineering_supervisor", "branch_manager"];
    const rankOf = (key: string) => (key === "chief_estimator" || key === "engineering_supervisor" || key === "branch_manager" ? 40 : key === "admin" ? 100 : null);
    assert.equal(slotRankFloor(listed, rankOf), 40);
    assert.equal(roleMeetsSlot({ roleKey: "engineering_supervisor", rank: 40, listed, floor: 40 }), true);
    assert.equal(roleMeetsSlot({ roleKey: "admin", rank: 100, listed, floor: 40 }), true);
    assert.equal(roleMeetsSlot({ roleKey: "estimator", rank: 20, listed, floor: 40 }), false);
    assert.equal(roleMeetsSlot({ roleKey: "project_manager", rank: null, listed, floor: 40 }), false);
  });
  it("lets the author open a review and keeps them from signing it", () => {
    assert.equal(maySignReview("ann", ["ann", "lee"]), false);
    assert.equal(maySignReview("lee", ["ann", null]), true);
    assert.equal(maySignReview("ada", ["ann", "lee"]), true);
  });
  it("counts shop wire with shop hours and leaves standby out", () => {
    const hours = reviewHours([
      { qty: 2, engHours: 1, engOtHours: 0.5, suDbHours: 3, suDbOtHours: 1, shopHours: 4, shopWireHours: 0.25, sbHours: 9, sbOtHours: 8 },
    ]);
    assert.equal(hours.engInhouse, 3);
    assert.equal(hours.engOnsite, 8);
    assert.equal(hours.shop, 8.5);
  });
});

describe("migration 0205", () => {
  it("opens a review for a pending published revision and leaves an approved one", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key, user_id text not null, number text not null, name text not null default '',
        client text not null default '', status text not null default 'estimate'
      );
      create table estimate_revisions (
        id serial primary key, user_id text not null, project_id int not null, rev int not null,
        status text not null default 'published', baseline double precision not null default 0
      );
      create table estimate_signoffs (
        id serial primary key, revision_id int not null, project_id int not null, status text not null, reason text not null default ''
      );
      create table line_items (
        id serial primary key, project_id int not null, qty double precision not null default 1,
        eng_hours double precision not null default 0, eng_ot_hours double precision not null default 0,
        su_db_hours double precision not null default 0, su_db_ot_hours double precision not null default 0,
        shop_hours double precision not null default 0, shop_wire_hours double precision not null default 0,
        sb_hours double precision not null default 0
      );
      create table employees (id serial primary key, shop_id text, user_id text);
      create table contract_review_settings (shop_id text primary key, required boolean not null default true);
      insert into contract_review_settings (shop_id, required) values ('*', true), ('north', true), ('south', false);
      insert into employees (shop_id, user_id) values ('north', 'north'), ('south', 'south');
      insert into projects (user_id, number, name, client, status) values
        ('north', 'E-100', 'North hall', 'North client', 'estimate'),
        ('north', 'E-101', 'North approved', 'North client', 'estimate'),
        ('south', 'E-200', 'South hall', 'South client', 'estimate');
      insert into estimate_revisions (user_id, project_id, rev, baseline) values
        ('north', 1, 1, 80000), ('north', 2, 1, 80000), ('south', 3, 1, 80000);
      insert into estimate_signoffs (revision_id, project_id, status) values (2, 2, 'approved');
      insert into line_items (project_id, qty, eng_hours, shop_hours, shop_wire_hours, sb_hours) values (1, 2, 1.5, 4, 0.5, 9);
    `);
    await db.exec(readFileSync(join(root, "migrations", "0205_contract_review_form.sql"), "utf8"));
    await db.exec(readFileSync(join(root, "migrations", "0205_contract_review_form.sql"), "utf8"));
    const rows = await q<{ proposal_number: string; eng_inhouse_hours: number; shop_hours: number }>(
      `select proposal_number, eng_inhouse_hours, shop_hours from contract_reviews order by proposal_number`,
    );
    assert.deepEqual(rows.map((row) => row.proposal_number), ["E-100"]);
    assert.equal(Number(rows[0].eng_inhouse_hours), 3);
    assert.equal(Number(rows[0].shop_hours), 9);
  });

  it("skips a shop that turned contract review off when hour columns are missing", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key, user_id text not null, number text not null, name text not null default '',
        client text not null default '', status text not null default 'estimate'
      );
      create table estimate_revisions (
        id serial primary key, user_id text not null, project_id int not null, rev int not null,
        status text not null default 'published', baseline double precision not null default 0
      );
      create table estimate_signoffs (
        id serial primary key, revision_id int not null, project_id int not null, status text not null, reason text not null default ''
      );
      create table employees (id serial primary key, shop_id text, user_id text);
      create table contract_review_settings (shop_id text primary key, required boolean not null default true);
      insert into contract_review_settings (shop_id, required) values ('*', true), ('north', true), ('south', false);
      insert into employees (shop_id, user_id) values ('north', 'north'), ('south', 'south');
      insert into projects (user_id, number, name, client) values
        ('north', 'E-100', 'North hall', 'North client'),
        ('south', 'E-200', 'South hall', 'South client');
      insert into estimate_revisions (user_id, project_id, rev, baseline) values
        ('north', 1, 1, 80000), ('south', 2, 1, 80000);
    `);
    await db.exec(readFileSync(join(root, "migrations", "0205_contract_review_form.sql"), "utf8"));
    const rows = await q<{ proposal_number: string }>(`select proposal_number from contract_reviews order by proposal_number`);
    assert.deepEqual(rows.map((row) => row.proposal_number), ["E-100"]);
  });
});

describe("contract review save", () => {
  it("writes this shop only", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table approval_settings (
        shop_id text primary key,
        estimates boolean not null default true
      );
      insert into approval_settings (shop_id, estimates) values ('*', true), ('north', true), ('south', true);
      create table shop_roles (
        shop_id text not null,
        slug text not null,
        label text not null,
        primary key (shop_id, slug)
      );
      insert into shop_roles (shop_id, slug, label) values
        ('north', 'estimator', 'Estimator'),
        ('south', 'estimator', 'Estimator');
      create table employees (id serial primary key, shop_id text);
    `);
    await db.exec(mig);
    const before = await q<{ ceiling: number }>(
      `select ceiling from contract_review_tiers where shop_id = 'south' and sort_order = 1`,
    );
    const saved = await saveContractReview(q, owner("north"), {
      required: false,
      tiers: SEEDED_TIERS.map((tier) => (tier.sortOrder === 1 ? { ...tier, ceiling: 40000 } : tier)),
      ranks: [{ slug: "estimator", rank: 25 }],
    });
    assert.equal(saved.required, false);
    assert.equal(saved.tiers[0]?.ceiling, 40000);
    assert.equal(saved.roles.find((role) => role.slug === "estimator")?.rank, 25);
    assert.equal(tierForAmount(saved.tiers, 40000)?.sortOrder, 2);
    const south = await q<{ ceiling: number; rank: number }>(
      `select t.ceiling, r.rank
         from contract_review_tiers t
         join shop_roles r on r.shop_id = 'south' and r.slug = 'estimator'
        where t.shop_id = 'south' and t.sort_order = 1`,
    );
    assert.equal(Number(south[0].ceiling), Number(before[0].ceiling));
    assert.equal(Number(south[0].rank), 20);
    await assert.rejects(
      saveContractReview(q, owner("north", { role: "estimator", isOwner: false }), {
        required: true,
        tiers: SEEDED_TIERS,
        ranks: [],
      }),
      /owner or admin/,
    );
    const company = await saveContractReview(
      q,
      owner("north", { platformDeveloper: true, isDeveloper: true, userId: "dev-1" }),
      { required: true, tiers: SEEDED_TIERS.map((tier) => (tier.sortOrder === 1 ? { ...tier, ceiling: 1000 } : tier)), ranks: [{ slug: "estimator", rank: 21 }] },
    );
    assert.equal(company.writesCompanyDefault, true);
    assert.equal(company.tiers[0]?.ceiling, 1000);
    const northCeiling = await q<{ ceiling: number; rank: number }>(
      `select t.ceiling, r.rank
         from contract_review_tiers t
         join shop_roles r on r.shop_id = 'north' and r.slug = 'estimator'
        where t.shop_id = 'north' and t.sort_order = 1`,
    );
    assert.equal(Number(northCeiling[0].ceiling), 40000);
    assert.equal(Number(northCeiling[0].rank), 21);
    const accept = readFileSync(join(root, "src/lib/accept-estimate.ts"), "utf8");
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    const server = readFileSync(join(root, "src/lib/contract-review.ts"), "utf8");
    const desk = readFileSync(join(root, "src/components/approval-settings-desk.tsx"), "utf8");
    const panel = readFileSync(join(root, "src/components/contract-review-settings.tsx"), "utf8");
    assert.match(accept, /assertAcceptable/);
    assert.match(jobs, /assertContractReviewForProject/);
    assert.match(server, /authMiddleware/);
    assert.equal(server.match(/\.middleware\(\[authMiddleware\]\)/g)?.length, 4);
    assert.ok(server.indexOf("commitMajorStep(") < server.indexOf("recordContractSignature("));
    assert.match(server, /contract\.sign/);
    const revisions = readFileSync(join(root, "src/lib/revisions.ts"), "utf8");
    assert.match(revisions, /voidProjectSignatures\([\s\S]*"reopened"/);
    assert.match(desk, /Contract review/);
    assert.match(panel, /Save contract review/);
    assert.match(panel, /StickySaveBar/);
    assert.doesNotMatch(server, /assertAcceptable/);
  });
});

describe("contract review signatures", () => {
  it("keeps signature 1 and signature 2 as different ranked people, and voids them on reopen or a changed revision", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key, user_id text not null, number text not null, name text not null default '',
        client text not null default '', status text not null default 'estimate', created_by text
      );
      create table estimate_revisions (
        id serial primary key, user_id text not null, project_id int not null, rev int not null,
        status text not null default 'published', published_by text
      );
      create table employees (
        id serial primary key, shop_id text not null, user_id text not null, role text not null,
        active boolean not null default true
      );
      create table shop_roles (
        id serial primary key, shop_id text not null, slug text not null, label text not null, rank integer
      );
      create table contract_review_settings (
        shop_id text primary key, required boolean not null default true
      );
      create table contract_review_tiers (
        id serial primary key, shop_id text not null, sort_order int not null,
        ceiling double precision, inclusive boolean not null default false,
        sig1_roles jsonb not null, sig2_roles jsonb not null, external boolean not null default false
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
    `);
    await db.exec(readFileSync(join(root, "migrations", "0206_contract_review_signatures.sql"), "utf8"));
    await q(
      `insert into projects (id, user_id, number, name, client, created_by) values (1, 'shop-user', '000100-2026', 'Panel', 'North mill', 'ann')`,
    );
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, published_by) values (1, 'shop-user', 1, 1, 'ann')`);
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, published_by) values (2, 'shop-user', 1, 2, 'ann')`);
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, published_by) values (3, 'shop-user', 1, 3, 'ann')`);
    await q(`insert into contract_review_settings (shop_id, required) values ('north', true)`);
    for (const tier of SEEDED_TIERS) {
      await q(
        `insert into contract_review_tiers (shop_id, sort_order, ceiling, inclusive, sig1_roles, sig2_roles, external)
         values ('north', $1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
        [tier.sortOrder, tier.ceiling, tier.inclusive, JSON.stringify(tier.sig1Roles), JSON.stringify(tier.sig2Roles), tier.external],
      );
    }
    await q(
      `insert into shop_roles (shop_id, slug, label, rank) values
        ('north', 'chief_estimator', 'Chief estimator', 40),
        ('north', 'president', 'President', 80),
        ('north', 'estimator', 'Estimator', 20)`,
    );
    await q(
      `insert into employees (shop_id, user_id, role) values
        ('north', 'ada', 'chief_estimator'),
        ('north', 'cam', 'president'),
        ('north', 'lee', 'estimator'),
        ('north', 'ann', 'estimator')`,
    );
    const open = {
      shopId: "north",
      projectId: 1,
      status: "estimate",
      bidState: "draft" as const,
      proposalNumber: "000100-2026",
      projectName: "Panel",
      customerName: "North mill",
      lines: [] as [],
    };
    await openContractReview(q, { ...open, revisionId: 1, amount: 2000000 });
    const review = await q<{ id: number }>(`select id from contract_reviews where revision_id = 1`);
    const reviewId = Number(review[0].id);
    await assert.rejects(recordContractSignature(q, "north", reviewId, "sig1", "ann"), /cannot sign/);
    await assert.rejects(recordContractSignature(q, "north", reviewId, "sig1", "lee"), /cannot sign/);
    await assert.rejects(recordContractSignature(q, "north", reviewId, "sig2", "ada"), /cannot sign/);
    await recordContractSignature(q, "north", reviewId, "sig1", "ada");
    await assert.rejects(recordContractSignature(q, "north", reviewId, "sig2", "ada"), /different people/);
    await recordContractSignature(q, "north", reviewId, "sig2", "cam");
    await q(`update contract_reviews set answers = $1::jsonb where revision_id = 1`, [JSON.stringify(answered())]);
    const ready = await gateForRevision(q, "north", 1);
    assert.equal(ready.ok, true);
    const can = await slotsViewerCanSign(q, "north", reviewId, "cam");
    assert.equal(can.sig1, false);
    assert.equal(can.sig2, false);
    await openContractReview(q, { ...open, revisionId: 2, amount: 2000000 });
    const still = await q<{ n: number }>(
      `select count(*)::int as n from contract_review_signatures where review_id = $1 and voided_at is null`,
      [reviewId],
    );
    assert.equal(Number(still[0].n), 2);
    await openContractReview(q, {
      ...open,
      revisionId: 3,
      amount: 2000000,
      lines: [{ qty: 1, engHours: 0, engOtHours: 0, suDbHours: 0, suDbOtHours: 0, shopHours: 4, shopWireHours: 0, sbHours: 0, sbOtHours: 0 }],
    });
    const changed = await q<{ n: number; reason: string }>(
      `select count(*)::int as n, max(voided_reason) as reason
         from contract_review_signatures where voided_at is not null`,
    );
    assert.equal(Number(changed[0].n), 2);
    assert.equal(changed[0].reason, "value_or_hours");
    const blocked = await gateForRevision(q, "north", 1);
    assert.equal(blocked.ok, false);
    await recordContractSignature(q, "north", reviewId, "sig1", "ada");
    await voidProjectSignatures(q, 1, "reopened");
    const cleared = await q<{ n: number }>(
      `select count(*)::int as n from contract_review_signatures where voided_at is null`,
    );
    assert.equal(Number(cleared[0].n), 0);
    await q(`insert into projects (id, user_id, number, created_by) values (2, 'shop-user', '000101-2026', 'lee')`);
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, published_by) values (4, 'shop-user', 2, 1, 'lee')`);
    await openContractReview(q, { ...open, projectId: 2, revisionId: 4, amount: 5000000, proposalNumber: "000101-2026" });
    const parent = await q<{ id: number }>(`select id from contract_reviews where revision_id = 4`);
    await assert.rejects(recordContractSignature(q, "north", Number(parent[0].id), "external", "ada"), /cannot sign/);
    await recordContractSignature(q, "north", Number(parent[0].id), "external", "cam");
    const parentRow = await q<{ user_id: string; signed_at: string }>(
      `select user_id, signed_at::text as signed_at from contract_review_signatures where review_id = $1 and slot = 'external' and voided_at is null`,
      [parent[0].id],
    );
    assert.equal(parentRow[0].user_id, "cam");
    assert.ok(parentRow[0].signed_at);
    await q(`update contract_reviews set answers = $1::jsonb where revision_id = 4`, [JSON.stringify(answered())]);
    const parentGate = await gateForRevision(q, "north", 4);
    assert.equal(parentGate.ok, true);
  });
});

const person = (partial: Partial<SignerPerson> & Pick<SignerPerson, "userId" | "roleSlug">): SignerPerson => ({
  userId: partial.userId,
  roleSlug: partial.roleSlug,
  name: partial.name ?? "Signer",
  roleLabel: partial.roleLabel ?? partial.roleSlug,
  rank: partial.rank ?? null,
  active: partial.active ?? true,
});

describe("contract review display and signers", () => {
  it("shows hours with at most two decimal places", () => {
    assert.equal(formatReviewHours(678.6674999999998), "678.67");
    assert.equal(formatReviewHours(8.5), "8.5");
    assert.equal(formatReviewHours(3), "3");
    assert.equal(formatReviewHours(0.1 + 0.2), "0.3");
    const hours = reviewHours([{ qty: 1, engHours: 678.6674999999998, engOtHours: 0, suDbHours: 0, suDbOtHours: 0, shopHours: 1.25, shopWireHours: 0 }]);
    assert.equal(formatReviewHours(hours.engInhouse), "678.67");
    assert.equal(formatReviewHours(hours.shop), "1.25");
  });

  it("opens a note when one is saved or the answer needs it", () => {
    assert.equal(reviewNoteOpen("", null, false), false);
    assert.equal(reviewNoteOpen("  ", "as_is", false), false);
    assert.equal(reviewNoteOpen("Move the feeder", "as_is", false), true);
    assert.equal(reviewNoteOpen("", "with_changes", false), true);
    assert.equal(reviewNoteOpen("", "as_is", true), true);
  });

  it("matches hyphen shop roles to underscore tier roles and skips the other slot", () => {
    const listed = ["engineering_supervisor", "branch_manager"];
    const floor = 40;
    const lead = person({
      userId: "signer-a",
      name: "Signer A",
      roleSlug: "engineering-supervisor",
      roleLabel: "Engineering Supervisor",
    });
    const branch = person({
      userId: "signer-b",
      name: "Signer B",
      roleSlug: "branch-manager",
      roleLabel: "Branch Manager",
    });
    const office = person({
      userId: "signer-c",
      name: "Signer C",
      roleSlug: "business-manager",
      roleLabel: "Business Manager",
    });
    const operations = person({
      userId: "signer-d",
      name: "Signer D",
      roleSlug: "director-of-operations",
      roleLabel: "Director of Operations",
    });
    const estimator = person({ userId: "writer-1", name: "Writer", roleSlug: "estimator", roleLabel: "Estimator" });
    const idle = person({ ...lead, userId: "signer-old", active: false });
    const custom = person({
      userId: "signer-e",
      name: "Signer E",
      roleSlug: "engineering-supervisor",
      roleLabel: "Field lead",
    });
    const people = [lead, branch, office, operations, estimator, idle, custom];
    const sig1 = eligibleSigners({ people, listed, floor, authors: ["writer-1"] }).map((row) => row.userId);
    assert.deepEqual(sig1.sort(), ["signer-a", "signer-b", "signer-c", "signer-d", "signer-e"]);
    assert.equal(roleListKey("engineering-supervisor", "Field lead"), "engineering_supervisor");
    assert.equal(roleListKey("business-manager", "Business Manager"), "business_manager");
    const sig2 = eligibleSigners({
      people,
      listed: ["business_manager", "director_of_operations"],
      floor: 60,
      authors: ["writer-1"],
      exceptUserId: "signer-c",
    }).map((row) => row.userId);
    assert.equal(sig2.includes("signer-c"), false);
    assert.equal(sig2.includes("signer-d"), true);
    assert.equal(sig2.includes("signer-a"), false);
    const rankOf = (key: string) => defaultRankFor(key, key);
    const published = contractTierRecipients({
      tiers: SEEDED_TIERS,
      amount: 80000,
      people: [
        ...people,
        person({ userId: "pm-1", name: "Planner", roleSlug: "project-manager", roleLabel: "Project Manager" }),
      ],
      authors: ["writer-1"],
      rankOf,
    });
    assert.equal(published.includes("signer-a"), true);
    assert.equal(published.includes("pm-1"), false);
    assert.equal(published.includes("writer-1"), false);
    assert.equal(published.includes("signer-old"), false);
    assert.deepEqual(
      contractTierRecipients({ tiers: SEEDED_TIERS, amount: 40000, people, authors: [], rankOf }),
      [],
    );
  });
});

describe("migration 0220", () => {
  it("folds hyphen tier keys and adds the signer columns", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table contract_reviews (id serial primary key, status text not null default 'open');
      create table contract_review_tiers (
        id serial primary key,
        shop_id text not null,
        sig1_roles jsonb not null,
        sig2_roles jsonb not null
      );
    `);
    await q(
      `insert into contract_review_tiers (shop_id, sig1_roles, sig2_roles) values
        ('shop-a', '["business-manager","engineering-supervisor"]'::jsonb, '["branch-manager","dir_of_operations"]'::jsonb),
        ('shop-b', '["business_manager"]'::jsonb, '["president"]'::jsonb)`,
    );
    const sql = readFileSync(join(root, "migrations", "0220_contract_review_signers.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const folded = await q<{ shop_id: string; sig1_roles: string[] | string; sig2_roles: string[] | string }>(
      `select shop_id, sig1_roles, sig2_roles from contract_review_tiers order by shop_id`,
    );
    const lists = (value: string[] | string) => (typeof value === "string" ? JSON.parse(value) : value) as string[];
    const shopA = folded.find((row) => row.shop_id === "shop-a");
    assert.deepEqual(lists(shopA?.sig1_roles ?? []).sort(), ["business_manager", "engineering_supervisor"]);
    assert.deepEqual(lists(shopA?.sig2_roles ?? []).sort(), ["branch_manager", "director_of_operations"]);
    const shopB = folded.find((row) => row.shop_id === "shop-b");
    assert.deepEqual(lists(shopB?.sig1_roles ?? []), ["business_manager"]);
    assert.deepEqual(lists(shopB?.sig2_roles ?? []), ["president"]);
    const columns = await q<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_name = 'contract_reviews' and column_name in ('sig1_user_id', 'sig2_user_id')
        order by column_name`,
    );
    assert.deepEqual(columns.map((row) => row.column_name), ["sig1_user_id", "sig2_user_id"]);
  });
});

describe("contract review sign request and lock", () => {
  it("creates a review on publish, blocks accept until both signatures, then locks", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table projects (
        id serial primary key, user_id text not null, number text not null, name text not null default '',
        client text not null default '', status text not null default 'estimate', created_by text
      );
      create table estimate_revisions (
        id serial primary key, user_id text not null, project_id int not null, rev int not null,
        status text not null default 'published', published_by text
      );
      create table employees (
        id serial primary key, shop_id text not null, user_id text not null, name text not null default '',
        role text not null, active boolean not null default true
      );
      create table shop_roles (
        id serial primary key, shop_id text not null, slug text not null, label text not null, rank integer
      );
      create table contract_review_settings (shop_id text primary key, required boolean not null default true);
      create table contract_review_tiers (
        id serial primary key, shop_id text not null, sort_order int not null,
        ceiling double precision, inclusive boolean not null default false,
        sig1_roles jsonb not null, sig2_roles jsonb not null, external boolean not null default false
      );
      create table contract_reviews (
        id serial primary key, shop_id text not null, project_id int not null, revision_id int not null unique,
        status text not null default 'open', amount double precision not null default 0,
        eng_inhouse_hours double precision not null default 0, eng_onsite_hours double precision not null default 0,
        shop_hours double precision not null default 0, proposal_number text not null default '',
        project_name text not null default '', customer_name text not null default '',
        scope text not null default 'new_job', answers jsonb not null default '{}',
        bid_due date, engineering_on date, install_on date, shop_est_on date, credit_on date,
        sig1_user_id text, sig2_user_id text,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now()
      );
    `);
    await db.exec(readFileSync(join(root, "migrations", "0206_contract_review_signatures.sql"), "utf8"));
    await q(`insert into projects (id, user_id, number, name, client, created_by) values (1, 'shop-user', 'EST-1', 'Panel', 'Sample customer', 'writer-1')`);
    await q(`insert into estimate_revisions (id, user_id, project_id, rev, published_by) values (1, 'shop-user', 1, 1, 'writer-1')`);
    await q(`insert into contract_review_settings (shop_id, required) values ('shop-a', true)`);
    for (const tier of SEEDED_TIERS) {
      await q(
        `insert into contract_review_tiers (shop_id, sort_order, ceiling, inclusive, sig1_roles, sig2_roles, external)
         values ('shop-a', $1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
        [tier.sortOrder, tier.ceiling, tier.inclusive, JSON.stringify(tier.sig1Roles), JSON.stringify(tier.sig2Roles), tier.external],
      );
    }
    await q(
      `insert into shop_roles (shop_id, slug, label) values
        ('shop-a', 'engineering-supervisor', 'Engineering Supervisor'),
        ('shop-a', 'business-manager', 'Business Manager'),
        ('shop-a', 'estimator', 'Estimator'),
        ('shop-a', 'project-manager', 'Project Manager')`,
    );
    await q(
      `insert into employees (shop_id, user_id, name, role, active) values
        ('shop-a', 'signer-a', 'Signer A', 'engineering-supervisor', true),
        ('shop-a', 'signer-b', 'Signer B', 'business-manager', true),
        ('shop-a', 'signer-old', 'Signer Old', 'engineering-supervisor', false),
        ('shop-a', 'planner', 'Planner', 'project-manager', true),
        ('shop-a', 'writer-1', 'Writer', 'estimator', true)`,
    );
    await openContractReview(q, {
      shopId: "shop-a",
      projectId: 1,
      revisionId: 1,
      status: "estimate",
      bidState: "draft",
      amount: 1000000,
      proposalNumber: "EST-1",
      projectName: "Panel",
      customerName: "Sample customer",
      lines: [],
    });
    const review = await q<{ id: number; status: string }>(`select id, status from contract_reviews where revision_id = 1`);
    assert.equal(review.length, 1);
    assert.equal(review[0].status, "open");
    const reviewId = Number(review[0].id);
    const recipients = await publishedReviewRecipients(q, "shop-a", 1000000, ["writer-1"]);
    assert.equal(recipients.includes("signer-a"), true);
    assert.equal(recipients.includes("signer-b"), true);
    assert.equal(recipients.includes("planner"), false);
    assert.equal(recipients.includes("writer-1"), false);
    assert.equal(recipients.includes("signer-old"), false);
    await assert.rejects(assertContractReview(q, "shop-a", 1), /consideration|Signature/);
    await saveReviewAnswers(q, "shop-a", 1, {
      answers: answered(),
      bidDue: null,
      engineeringOn: null,
      installOn: null,
      shopEstOn: null,
      creditOn: null,
    });
    await assert.rejects(assertContractReview(q, "shop-a", 1), /Signature 1 is still required/);
    await assert.rejects(requestContractSigner(q, "shop-a", reviewId, "sig1", "signer-old"), /cannot sign/);
    await assert.rejects(requestContractSigner(q, "shop-a", reviewId, "sig1", "writer-1"), /cannot sign/);
    await requestContractSigner(q, "shop-a", reviewId, "sig1", "signer-a");
    await assert.rejects(requestContractSigner(q, "shop-a", reviewId, "sig2", "signer-a"), /different people/);
    await requestContractSigner(q, "shop-a", reviewId, "sig2", "signer-b");
    await assert.rejects(recordContractSignature(q, "shop-a", reviewId, "sig2", "signer-a"), /someone else/);
    await recordContractSignature(q, "shop-a", reviewId, "sig1", "signer-a");
    const half = await q<{ status: string }>(`select status from contract_reviews where id = $1`, [reviewId]);
    assert.equal(half[0].status, "open");
    await assert.rejects(assertContractReview(q, "shop-a", 1), /Signature 2 is still required/);
    await recordContractSignature(q, "shop-a", reviewId, "sig2", "signer-b");
    const locked = await q<{ status: string }>(`select status from contract_reviews where id = $1`, [reviewId]);
    assert.equal(locked[0].status, "locked");
    await assert.rejects(
      saveReviewAnswers(q, "shop-a", 1, {
        answers: answered(),
        bidDue: null,
        engineeringOn: null,
        installOn: null,
        shopEstOn: null,
        creditOn: null,
      }),
      /locked/,
    );
    await assert.rejects(recordContractSignature(q, "shop-a", reviewId, "sig1", "signer-b"), /different people|cannot sign|locked/);
    const ready = await gateForRevision(q, "shop-a", 1);
    assert.equal(ready.ok, true);
    const revisions = readFileSync(join(root, "src/lib/revisions.ts"), "utf8");
    const publish = revisions.slice(revisions.indexOf("export const publishRevision"), revisions.indexOf("async function runAccept"));
    assert.match(publish, /openContractReview\(/);
    assert.match(publish, /notifyContractReviewPublished\(/);
    assert.doesNotMatch(publish, /fanoutApproval\(/);
    const accept = readFileSync(join(root, "src/lib/accept-estimate.ts"), "utf8");
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    assert.match(accept, /assertAcceptable/);
    assert.match(jobs, /assertContractReviewForProject/);
    const form = readFileSync(join(root, "src/components/contract-review-form.tsx"), "utf8");
    const bits = readFileSync(join(root, "src/components/contract-review-bits.tsx"), "utf8");
    assert.match(form, /requestContractSignature/);
    assert.match(form, /reviewNoteOpen/);
    assert.match(form, /status === "locked"/);
    assert.match(form, /MajorStepUp/);
    assert.match(bits, /\+ Add note/);
    assert.match(bits, /scrollHeight/);
    assert.match(bits, /review-date-input/);
    assert.match(bits, /Choose who signs/);
    assert.match(bits, /formatReviewHours/);
  });
});
