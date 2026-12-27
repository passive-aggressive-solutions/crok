import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { seedSample } from "./seed-sample.mjs";
import { SAMPLE_SEED_DEV_ENV } from "./sample-seed-gate.mjs";
import { createOwnerRecord } from "./crok-admin-owner.mjs";
import { resolveEstimateScope } from "../src/lib/estimate-scope-core.ts";
import { listCustomers } from "../src/lib/accounting-core.ts";
import { listAccounts, listOpportunities } from "../src/lib/crm-core.ts";
import { listFieldJobsFor } from "../src/lib/job-shop-actions.ts";
import { listMaterials, listRequests } from "../src/lib/job-materials-core.ts";
import { listQueue } from "../src/lib/approvals-core.ts";
import { shopUserIds } from "../src/lib/approvals-settings.ts";

async function migrated() {
  const db = new PGlite();
  const dir = join(import.meta.dirname, "..", "migrations");
  const files = (await readdir(dir)).filter((n) => n.endsWith(".sql")).sort();
  for (const name of files) {
    await db.exec(await readFile(join(dir, name), "utf8"));
  }
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  return { db, q };
}

async function shopIdFor(q, userId) {
  const who = await q(`select coalesce(email, '') as email from "user" where id = $1`, [userId]);
  const email = String(who[0]?.email ?? "").trim().toLowerCase();
  if (email) {
    const named = await q(
      `select shop_id from employees
        where lower(email) = $1 and active = true
        order by case role when 'developer' then 0 when 'owner' then 1 when 'chief_estimator' then 2 else 3 end
        limit 1`,
      [email],
    );
    if (named[0]?.shop_id) return String(named[0].shop_id);
  }
  const byUser = await q(`select shop_id from employees where user_id = $1 limit 1`, [userId]);
  if (byUser[0]?.shop_id) return String(byUser[0].shop_id);
  return userId;
}

async function estimateRows(q, userId) {
  const shopId = await shopIdFor(q, userId);
  const scope = resolveEstimateScope(
    { userId, shopId, level: "admin", isOwner: true, isDeveloper: false },
    "view",
  );
  return q(
    `select id, name, status from projects where user_id = $1 order by id`,
    [scope.dataUserId],
  );
}

async function listsFor(q, userId) {
  const shopId = await shopIdFor(q, userId);
  const email = String((await q(`select email from "user" where id = $1`, [userId]))[0]?.email ?? "");
  const scope = resolveEstimateScope(
    { userId, shopId, level: "admin", isOwner: true, isDeveloper: false },
    "view",
  );
  const projects = await q(
    `select id, name, status, client from projects where user_id = $1`,
    [scope.dataUserId],
  );
  const jobs = projects.filter((p) => p.status === "won" || p.status === "active");
  const estimates = projects.filter((p) => p.status === "estimate");
  const users = await shopUserIds(q, { shopId, userId, canEdit: false });
  const year = new Date().getUTCFullYear();
  const field = await listFieldJobsFor(q, userId, { users, shopId, bypass: false }, year, year);
  const actor = { userId, shopId, role: "owner", isOwner: true, isDeveloper: false };
  const materials = field[0] ? await listMaterials(q, actor, Number(field[0].id)) : [];
  const requests = await listRequests(q, actor, "history");
  const customers = await listCustomers(q, { userId, shopId, canEdit: true });
  const accounts = await listAccounts(q, { userId, shopId, name: email, canEdit: true, isAdmin: true });
  const leads = await listOpportunities(q, { userId, shopId, name: email, canEdit: true, isAdmin: true });
  const queue = await listQueue(q, actor, "pending");
  const approved = await listQueue(q, actor, "approved");
  const chat = await q(
    `select c.id from chat_conversations c
       join chat_members m on m.conversation_id = c.id and m.user_id = $1
      where c.shop_id = $2`,
    [userId, shopId],
  );
  const messages = chat.length
    ? await q(`select id from chat_messages where conversation_id = any($1::int[])`, [chat.map((c) => c.id)])
    : [];
  const recruit = await q(`select id from recruit_job where shop_id = $1 and is_demo = false`, [shopId]);
  const candidates = await q(`select id from recruit_application where shop_id = $1`, [shopId]);
  const calendar = await q(
    `select s.id from schedule_items s join projects p on p.id = s.project_id where p.user_id = $1`,
    [scope.dataUserId],
  );
  const time = await q(
    `select pay, extract(dow from work_date)::int as dow from time_segments where user_id = any($1::text[])`,
    [users],
  );
  return { shopId, jobs, estimates, field, materials, requests, customers, accounts, leads, queue, approved, chat, messages, recruit, candidates, calendar, time };
}

function assertVisible(seen, label) {
  assert.ok(seen.jobs.length > 0, `${label}: jobs`);
  assert.ok(seen.estimates.length >= 8, `${label}: estimates`);
  assert.ok(seen.field.length > 0, `${label}: field jobs`);
  assert.ok(seen.materials.length > 0, `${label}: materials`);
  assert.ok(seen.requests.length > 0, `${label}: purchase orders`);
  assert.ok(seen.customers.length > 0, `${label}: customers`);
  assert.ok(seen.accounts.length > 0, `${label}: crm accounts`);
  assert.ok(seen.leads.some((o) => o.stage === "lead"), `${label}: leads`);
  assert.ok(seen.queue.length + seen.approved.length > 0, `${label}: receipts`);
  assert.ok(seen.chat.length > 0, `${label}: chat`);
  assert.ok(seen.messages.length > 0, `${label}: messages`);
  assert.ok(seen.recruit.length > 0, `${label}: recruit`);
  assert.ok(seen.candidates.length > 0, `${label}: candidates`);
  assert.ok(seen.calendar.length > 0, `${label}: calendar`);
  const dow = (t) => Number(t.dow);
  assert.ok(seen.time.some((t) => t.pay === "straight"), `${label}: straight time`);
  assert.ok(seen.time.some((t) => t.pay === "ot" && dow(t) !== 0 && dow(t) !== 6), `${label}: overtime`);
  assert.ok(seen.time.some((t) => dow(t) === 0 || dow(t) === 6), `${label}: weekend`);
  assert.equal(seen.jobs.some((j) => String(j.name).includes("Lexington")), false);
  assert.equal(seen.estimates.some((j) => String(j.name).includes("Lexington")), false);
  assert.equal(seen.field.some((j) => String(j.name).includes("Lexington")), false);
  assert.equal(seen.accounts.some((a) => String(a.name).includes("Lexington")), false);
  assert.equal(seen.leads.some((o) => String(o.name).includes("Lexington")), false);
}

test("sample seed loads Harbor & Pine, then skips", async () => {
  const logs = [];
  const orig = console.log;
  console.log = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
    orig(...args);
  };
  const { q } = await migrated();
  let first;
  try {
    first = await seedSample(q, SAMPLE_SEED_DEV_ENV);
  } finally {
    console.log = orig;
  }
  assert.equal(first.loaded, true);
  const jobs = await q(`select count(*)::int as n from projects where user_id = 'sample-owner' and status in ('won', 'active', 'closed')`);
  const estimates = await q(`select count(*)::int as n from projects where user_id = 'sample-owner' and status = 'estimate'`);
  assert.ok(Number(jobs[0].n) >= 15 && Number(jobs[0].n) <= 25);
  assert.ok(Number(estimates[0].n) >= 8 && Number(estimates[0].n) <= 12);
  const roles = await q(`select slug from shop_roles where shop_id = 'sample-owner'`);
  for (const slug of ["owner", "admin", "it_admin", "it", "chief_estimator", "estimator", "viewer", "developer", "project_manager"]) {
    assert.ok(roles.some((r) => r.slug === slug), slug);
  }
  const weekend = await q(`select shop_id, weekend_ot from time_shop_settings where shop_id in ('sample-owner', 'sample-lexington') order by shop_id`);
  assert.deepEqual(weekend.map((r) => r.shop_id), ["sample-lexington", "sample-owner"]);
  for (const row of weekend) assert.equal(row.weekend_ot, false, row.shop_id);
  const chiefRole = await q(`select defaults from shop_roles where shop_id = 'sample-owner' and slug = 'chief_estimator'`);
  const chiefDefaults = typeof chiefRole[0].defaults === "string" ? JSON.parse(chiefRole[0].defaults) : chiefRole[0].defaults;
  assert.equal(chiefDefaults.time, "edit");
  const access = await q(
    `select e.user_id, a.module_id, a.access
       from employee_access a
       join employees e on e.id = a.employee_id
      where e.user_id in ('sample-chief', 'sample-admin', 'sample-estimator', 'sample-pm')`,
  );
  const level = (user, mod) => access.find((r) => r.user_id === user && r.module_id === mod)?.access;
  assert.equal(level("sample-chief", "time"), "edit");
  assert.equal(level("sample-chief", "estimate"), "admin");
  assert.equal(level("sample-admin", "estimate"), "edit");
  assert.equal(level("sample-admin", "time"), "edit");
  assert.equal(level("sample-admin", "crok"), "none");
  assert.equal(level("sample-estimator", "estimate"), "edit");
  assert.equal(level("sample-pm", "job"), "admin");
  assert.ok(access.filter((r) => r.user_id === "sample-chief").length >= 8);
  const prefs = await q(
    `select user_id, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id
       from print_prefs where user_id in ('sample-owner', 'sample-lexington') order by user_id`,
  );
  assert.deepEqual(prefs.map((r) => r.user_id), ["sample-lexington", "sample-owner"]);
  for (const row of prefs) {
    assert.ok(Math.abs(Number(row.overhead_pct) - 0.1) < 1e-9, row.user_id);
    assert.ok(Math.abs(Number(row.profit_pct) - 0.15) < 1e-9, row.user_id);
    assert.ok(Math.abs(Number(row.tax_pct) - 0.0825) < 1e-9, row.user_id);
    assert.equal(Number(row.print_valid_days), 30, row.user_id);
    assert.ok(row.terms_id, row.user_id);
  }
  const terms = await q(
    `select user_id, title from terms_docs where title = 'Standard Terms (sample)' order by user_id`,
  );
  assert.deepEqual(terms.map((r) => r.user_id), ["sample-lexington", "sample-owner"]);
  const company = await q(`select name from company where id = 1`);
  assert.equal(company[0]?.name, "Harbor & Pine Electric");
  const bands = await q(`select estimates, estimate_bands from approval_settings where shop_id = 'sample-owner'`);
  assert.equal(bands[0]?.estimates, true);
  const bandList = typeof bands[0].estimate_bands === "string" ? JSON.parse(bands[0].estimate_bands) : bands[0].estimate_bands;
  assert.equal(Number(bandList[0].from), 25000);
  assert.equal(Number(bandList[1].from), 100000);
  const pending = await q(
    `select count(*)::int as n from estimate_revisions r
       join projects p on p.id = r.project_id
       left join estimate_signoffs s on s.revision_id = r.id
      where p.user_id = 'sample-owner' and p.status = 'estimate' and r.baseline >= 25000 and s.id is null`,
  );
  assert.ok(Number(pending[0].n) >= 1);
  const decisions = await q(`select status, count(*)::int as n from estimate_signoffs group by status`);
  assert.ok(decisions.some((d) => d.status === "approved" && Number(d.n) >= 1));
  assert.ok(decisions.some((d) => d.status === "rejected" && Number(d.n) >= 1));
  const labor = await q(
    `select e.user_id, a.allocation_pct, a.note, a.is_test, coalesce((to_jsonb(f) ->> 'is_test')::boolean, false) as job_test
       from resource_assignments a
       join employees e on e.id = a.employee_id
       join field_jobs f on f.id = a.field_job_id
      where a.shop_id = 'sample-owner' and a.created_by = 'seed-sample'`,
  );
  assert.equal(labor.length, 5, "sample assignments");
  assert.ok(labor.every((row) => row.is_test === row.job_test));
  assert.equal(labor.some((row) => row.note === "Owner walkthroughs"), false);
  const assigned = new Set(labor.map((row) => row.user_id));
  for (const id of ["sample-owner", "sample-admin", "sample-it", "sample-it-admin", "sample-dev"]) {
    assert.equal(assigned.has(id), false, id);
  }
  const foreman = labor.filter((row) => row.user_id === "sample-foreman");
  assert.deepEqual(foreman.map((row) => Number(row.allocation_pct)).sort((a, b) => a - b), [80, 100]);
  const sisterLabor = await q(`select count(*)::int as n from resource_assignments where shop_id = 'sample-lexington'`);
  assert.equal(Number(sisterLabor[0].n), 0);
  console.log = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
    orig(...args);
  };
  let second;
  try {
    second = await seedSample(q, SAMPLE_SEED_DEV_ENV);
  } finally {
    console.log = orig;
  }
  assert.match(second.skipped, /already loaded/);
  const laborAfter = await q(`select count(*)::int as n from resource_assignments where shop_id = 'sample-owner' and created_by = 'seed-sample'`);
  assert.equal(Number(laborAfter[0].n), labor.length);
  assert.deepEqual(
    logs.filter((line) => line.startsWith("[seed-sample] Ensured ")),
    [
      "[seed-sample] Ensured 5 sample assignments.",
      "[seed-sample] Ensured 5 sample assignments.",
    ],
  );
  const still = await q(`select count(*)::int as n from projects where user_id = 'sample-owner'`);
  assert.equal(Number(still[0].n), Number(jobs[0].n) + Number(estimates[0].n));
});

test("seed then create-owner shows every module to that owner", async () => {
  const { q } = await migrated();
  assert.equal((await seedSample(q, SAMPLE_SEED_DEV_ENV)).loaded, true);
  await q("begin");
  const owner = await createOwnerRecord(q, { email: "pat.owner@example.test", name: "Pat Owner" }, SAMPLE_SEED_DEV_ENV);
  await q("commit");
  assert.equal(owner.adopted, true);
  const seen = await listsFor(q, owner.userId);
  assert.equal(seen.shopId, "sample-owner");
  assertVisible(seen, "seed then owner");
  const onOwner = await q(
    `select a.note
       from resource_assignments a
       join employees e on e.id = a.employee_id
      where e.shop_id = 'sample-owner' and e.user_id = $1 and a.created_by = 'seed-sample'`,
    [owner.userId],
  );
  assert.deepEqual(onOwner, []);
  const retired = await q(`select email from "user" where id = 'sample-owner-retired'`);
  assert.equal(retired[0]?.email, "retired-owner@sample.invalid");
  const placeholder = await q(`select id from "user" where id = 'sample-owner'`);
  assert.equal(placeholder.length, 0);
});

test("create-owner then seed files the sample company on that owner", async () => {
  const { q } = await migrated();
  await q("begin");
  const owner = await createOwnerRecord(q, { email: "pat.owner@example.test", name: "Pat Owner" }, SAMPLE_SEED_DEV_ENV);
  await q("commit");
  assert.equal(owner.adopted, false);
  const logs = [];
  const orig = console.log;
  console.log = (...args) => {
    logs.push(args.map((part) => String(part)).join(" "));
    orig(...args);
  };
  let loaded;
  try {
    loaded = await seedSample(q, SAMPLE_SEED_DEV_ENV);
  } finally {
    console.log = orig;
  }
  assert.equal(loaded.loaded, true);
  const seen = await listsFor(q, owner.userId);
  assert.equal(seen.shopId, "sample-owner");
  assertVisible(seen, "owner then seed");
  const owners = await q(`select email from shop_owner`);
  assert.deepEqual(owners.map((r) => r.email), ["pat.owner@example.test"]);
  const onOwner = await q(
    `select count(*)::int as n
       from resource_assignments a
       join employees e on e.id = a.employee_id
      where a.shop_id = 'sample-owner' and a.created_by = 'seed-sample' and e.user_id = $1`,
    [owner.userId],
  );
  assert.equal(Number(onOwner[0].n), 0);
  const sampleLabor = await q(
    `select e.user_id, a.allocation_pct
       from resource_assignments a
       join employees e on e.id = a.employee_id
      where a.shop_id = 'sample-owner' and a.created_by = 'seed-sample'`,
  );
  assert.equal(sampleLabor.length, 5);
  assert.equal(sampleLabor.some((row) => row.user_id === "sample-owner"), false);
  assert.deepEqual(
    sampleLabor.filter((row) => row.user_id === "sample-foreman").map((row) => Number(row.allocation_pct)).sort((a, b) => a - b),
    [80, 100],
  );
  assert.deepEqual(logs.filter((line) => line.startsWith("[seed-sample] Ensured ")), [
    "[seed-sample] Ensured 5 sample assignments.",
  ]);
});

test("an owner created after an older seed sees nothing until seed is run again", async () => {
  const { q } = await migrated();
  assert.equal((await seedSample(q, SAMPLE_SEED_DEV_ENV)).loaded, true);
  await q(`delete from shop_owner where source = 'sample' or email like '%@sample.invalid'`);
  await q(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ('staging-owner', 'Pat Owner', 'pat.owner@example.test', false, now(), now())`,
  );
  await q(`insert into shop_owner (email, source) values ('pat.owner@example.test', 'cli')`);
  const before = await estimateRows(q, "staging-owner");
  assert.equal(before.length, 0);
  const again = await seedSample(q, SAMPLE_SEED_DEV_ENV);
  assert.equal(again.adopted, true);
  const seen = await listsFor(q, "staging-owner");
  assert.equal(seen.shopId, "sample-owner");
  assertVisible(seen, "adopt on re-seed");
});
