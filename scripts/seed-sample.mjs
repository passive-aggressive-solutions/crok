#!/usr/bin/env node
/**
 * Load Harbor & Pine Electric, a fictional sample company, into a CROK database.
 * Off unless CROK_ALLOW_SAMPLE_SEED=1. Production and staging refuse even then.
 *
 *   CROK_ALLOW_SAMPLE_SEED=1 crok seed-sample
 *   CROK_ALLOW_SAMPLE_SEED=1 crok seed-sample --replace --confirm owner@example.com
 *   CROK_ALLOW_SAMPLE_SEED=1 node scripts/seed-sample.mjs
 *
 * Safe to run more than once. Skips in demo mode, when the database already
 * belongs to a live company, and when the sample company is already loaded
 * and its owner seat is the real owner. An older sample (Sample Builders, or
 * Harbor & Pine itself) is replaced only with --replace --confirm <owner email>.
 * That removes rows marked as the sample and reloads Harbor & Pine on that
 * owner's account. It does not change the owner's login. Either order works:
 *   seed-sample, then create-owner  — create-owner takes the sample owner seat
 *   create-owner, then seed-sample  — the sample rows are filed on that owner
 * An older install that seeded first and then created the owner (lists empty)
 * is repaired by running seed-sample again, or `crok admin adopt-sample`.
 * No password is stored. A second sample shop (Lexington) stays separate.
 */
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { samplePlan, sampleSkipReason, SAMPLE_EMAIL_SUFFIX } from "./seed-sample-core.mjs";
import { sampleSeedRefusal } from "./sample-seed-gate.mjs";
import { adoptSampleOwner, SAMPLE_SHOP_ID } from "./sample-adopt.mjs";
import { formatRemoved, leftoverLines, runSampleReplace } from "./sample-replace.mjs";
import { applySampleEstimateDefaults } from "./sample-estimate-defaults.mjs";
import { ensureSampleOffices } from "./sample-offices.mjs";

const SHOP = SAMPLE_SHOP_ID;
const SISTER = "sample-lexington";
const OWNER_EMAIL = `owner${SAMPLE_EMAIL_SUFFIX}`;
const COMPANY = "Harbor & Pine Electric";

const STAFF = [
  ["sample-owner", "Avery Chen", OWNER_EMAIL, "owner"],
  ["sample-admin", "Morgan Blake", `morgan${SAMPLE_EMAIL_SUFFIX}`, "admin"],
  ["sample-it-admin", "Riley Nguyen", `riley${SAMPLE_EMAIL_SUFFIX}`, "it_admin"],
  ["sample-it", "Sam Ortega", `sam${SAMPLE_EMAIL_SUFFIX}`, "it"],
  ["sample-chief", "Quinn Adler", `quinn${SAMPLE_EMAIL_SUFFIX}`, "chief_estimator"],
  ["sample-estimator", "Jordan Hale", `jordan${SAMPLE_EMAIL_SUFFIX}`, "estimator"],
  ["sample-foreman", "Casey Ruiz", `casey${SAMPLE_EMAIL_SUFFIX}`, "viewer"],
  ["sample-dev", "Drew Patel", `drew${SAMPLE_EMAIL_SUFFIX}`, "developer"],
  ["sample-pm", "Harper Lin", `harper${SAMPLE_EMAIL_SUFFIX}`, "project_manager"],
];

const SISTER_STAFF = [
  ["sample-lex-owner", "Lane Brooks", `lane${SAMPLE_EMAIL_SUFFIX}`, "owner"],
  ["sample-lex-est", "Noah Pike", `noah${SAMPLE_EMAIL_SUFFIX}`, "estimator"],
];

const ACCESS_MODULES = ["estimate", "job", "time", "labor", "recruit", "account", "report", "expense", "material", "manufacture", "storage", "chat", "mail", "crok"];

/** Full module map. A partial row set would hide every module that was left out. */
function accessJson(partial) {
  const out = Object.fromEntries(ACCESS_MODULES.map((id) => [id, "none"]));
  Object.assign(out, partial);
  return JSON.stringify(out);
}

const ROLES = [
  ["owner", "Owner", true, accessJson({ estimate: "admin", job: "admin", time: "admin", labor: "admin", recruit: "admin", account: "admin", report: "admin", expense: "admin", material: "admin", manufacture: "admin", storage: "admin", chat: "admin", mail: "admin", crok: "admin" })],
  ["admin", "Admin", true, accessJson({ estimate: "edit", job: "edit", time: "edit", labor: "edit", recruit: "edit", account: "edit", report: "edit", expense: "edit", material: "edit", manufacture: "edit", storage: "edit", chat: "edit", mail: "edit" })],
  ["it_admin", "IT Admin", true, accessJson({ estimate: "view", job: "view", time: "view", labor: "view", report: "view", material: "view", storage: "view", chat: "view" })],
  ["it", "IT", true, accessJson({ estimate: "view", labor: "view", report: "view", chat: "view" })],
  ["chief_estimator", "Chief Estimator", true, accessJson({ estimate: "admin", job: "edit", time: "edit", labor: "view", report: "view", material: "admin", manufacture: "edit", storage: "view", chat: "edit" })],
  ["estimator", "Estimator", true, accessJson({ estimate: "edit", job: "view", time: "edit", labor: "view", report: "view", material: "view", manufacture: "edit", storage: "view", chat: "edit" })],
  ["viewer", "Viewer", true, accessJson({ estimate: "view", job: "view", time: "edit", labor: "view", report: "view", chat: "edit" })],
  ["developer", "Developer", true, accessJson({ estimate: "admin", job: "admin", time: "admin", labor: "admin", recruit: "admin", account: "admin", report: "admin", expense: "admin", material: "admin", manufacture: "admin", storage: "admin", chat: "admin", mail: "admin", crok: "admin" })],
  ["project_manager", "Project Manager", false, accessJson({ estimate: "edit", job: "admin", time: "edit", labor: "edit", report: "view", expense: "edit", storage: "edit", chat: "edit" })],
];

function defaultsFor(role) {
  const row = ROLES.find((r) => r[0] === role);
  return row ? row[3] : accessJson({ estimate: "view", job: "view", time: "edit", labor: "view", report: "view", chat: "edit" });
}

const JOBS = [
  ["Cedar Row clinic fit-out", "Cedar Row Medical", "active"],
  ["Millhouse lobby refresh", "Millhouse Properties", "active"],
  ["Redbird bay lighting", "Redbird Transit", "won"],
  ["Westfork hall power", "Westfork Data Hall", "active"],
  ["Maple Court unit panels", "Maple Court Apartments", "won"],
  ["Stonebridge sanctuary", "Stonebridge Church", "active"],
  ["Kindling brewhouse", "Kindling Brewery", "closed"],
  ["Paperkite floor", "Paperkite Offices", "active"],
  ["Lumen dental chairs", "Lumen Dental", "won"],
  ["Fourth Kettle roaster", "Fourth Kettle Coffee", "active"],
  ["Wide water pump house", "Wide Water Utilities", "closed"],
  ["North pier cameras", "North Pier Authority", "won"],
  ["Elm school kitchen", "Elm School District", "active"],
  ["Copper loft units", "Copper Loft Living", "won"],
  ["Sable warehouse docks", "Sable Logistics", "closed"],
  ["Ivy court site", "Ivy Court HOA", "active"],
  ["Brightline platform", "Brightline Theaters", "won"],
  ["Old mill service", "Old Mill Cafe", "closed"],
];

const ESTIMATES = [
  { name: "Lantern gym lighting", client: "Lantern Ridge Schools", baseline: 8200, by: "sample-estimator" },
  { name: "Hearth cooler circuits", client: "Hearth and Rye Grocers", baseline: 42000, by: "sample-estimator" },
  { name: "Glassboat pier feed", client: "Glassboat Marina", baseline: 180000, by: "sample-chief" },
  { name: "Pinetop imaging suite", client: "Pinetop Clinics", baseline: 55000, by: "sample-estimator", sign: { status: "approved", by: "sample-chief", band: 25000, reason: "" } },
  { name: "Snowline lift house", client: "Snowline Lodge", baseline: 90000, by: "sample-estimator", sign: { status: "rejected", by: "sample-admin", band: 25000, reason: "Scope is still moving." } },
  { name: "Bricklane rack power", client: "Bricklane Warehouse", baseline: 30000, rev2: 48000, by: "sample-estimator", sign: { status: "approved", by: "sample-chief", band: 25000, reason: "" } },
  { name: "Oakbind reading room", client: "Oakbind Library", baseline: 12000, by: "sample-estimator" },
  { name: "Clover oven line", client: "Clover Street Bakery", baseline: 64000, by: "sample-estimator" },
  { name: "Riverbend pool deck", client: "Riverbend YMCA", baseline: 21000, by: "sample-estimator" },
  { name: "Harborlight ballroom", client: "Harborlight Hotel", baseline: 125000, by: "sample-chief" },
];

const LEADS = [
  ["Cedar Row Medical", "customer", "Dana Cho", "Facilities", "lead", "Imaging wing expansion", 180000],
  ["Millhouse Properties", "owner", "Evan Brooks", "Asset manager", "quoted", "Lobby and garage lighting", 64000],
  ["Redbird Transit", "customer", "Mina Shah", "Project lead", "won", "Bay lighting package", 42000],
  ["Glassboat Marina", "prospect", "Theo Lang", "Harbormaster", "lead", "Pier feed and pedestals", 210000],
];

function utcDay(offset) {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

function previousDow(dow) {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  const delta = (d.getUTCDay() - dow + 7) % 7 || 7;
  d.setUTCDate(d.getUTCDate() - delta);
  return d.toISOString().slice(0, 10);
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {Record<string, string | undefined>} [env]
 * @param {{ replace?: boolean, confirm?: string }} [args]
 */
export async function seedSample(q, env = process.env, args = {}) {
  const refused = sampleSeedRefusal(env);
  if (refused) return { ok: false, message: refused };
  if (args.replace) {
    const result = await runSampleReplace(q, { confirm: args.confirm, env, loadSample });
    if (!result.ok) return result;
    console.log(`[seed-sample] Removed sample rows: ${formatRemoved(result.removed)}.`);
    for (const line of leftoverLines(result.leftover.plan)) console.log(`[seed-sample] ${line}`);
    for (const shop of result.leftover.removed) {
      console.log(`[seed-sample] Removed empty leftover shop ${shop.shopId} (${shop.people} people). The owner login was not changed.`);
    }
    console.log(`[seed-sample] ${COMPANY} is loaded on ${result.email}'s account (${JOBS.length} jobs, ${ESTIMATES.length} estimates, time, receipts, purchase orders, customers, leads, careers posts, chat, calendar).`);
    console.log("[seed-sample] The owner's login, password, authenticator, and sessions were not changed.");
    return { ok: true, replaced: true, email: result.email };
  }
  const table = await q(`select to_regclass('public."user"')::text as t`);
  if (!table[0]?.t) {
    return { ok: false, message: "the account table is missing. Run: sudo crok migrate" };
  }
  const counts = await q(
    `select
       count(*) filter (where email not like $1)::int as foreign_users,
       count(*) filter (where email like $1)::int as sample_users
     from "user"`,
    [`%${SAMPLE_EMAIL_SUFFIX}`],
  );
  const owners = await q(
    `select o.email, u.id
       from shop_owner o
       left join "user" u on lower(u.email) = lower(o.email)
      where coalesce(o.source, '') <> 'sample'
        and o.email not like $1`,
    [`%${SAMPLE_EMAIL_SUFFIX}`],
  ).catch(() => []);
  const seat = await q(
    `select user_id from employees where shop_id = $1 and role = 'owner' order by id limit 1`,
    [SHOP],
  ).catch(() => []);
  const real = owners.filter((o) => o.id);
  const seated = real.length === 1 && seat[0] && String(seat[0].user_id) === String(real[0].id);
  const plan = samplePlan({
    demoMode: env.CROK_DEMO_MODE === "1",
    foreignUsers: Number(counts[0]?.foreign_users ?? 0),
    sampleUsers: Number(counts[0]?.sample_users ?? 0),
    realOwnerCount: real.length,
    ownerSeated: Boolean(seated),
  });
  // sampleSkipReason is the message half of samplePlan, kept for the skip contract.
  if (plan.action === "skip") {
    if (String(plan.message ?? "").includes("already loaded")) await backfillSampleLabor(q);
    return { ok: true, skipped: plan.message ?? sampleSkipReason({}) };
  }
  if (plan.action === "adopt") {
    const row = real[0];
    const named = await q(`select name from "user" where id = $1`, [row.id]);
    await q("begin");
    try {
      await adoptSampleOwner(q, { userId: String(row.id), email: String(row.email), name: String(named[0]?.name || row.email) }, env);
      await q("commit");
    } catch (err) {
      await q("rollback").catch(() => undefined);
      throw err;
    }
    console.log(`[seed-sample] Seated ${row.email} on the ${COMPANY} sample shop. Jobs, estimates, and the other sample rows are on this account.`);
    console.log("[seed-sample] The password and the authenticator were not changed.");
    return { ok: true, adopted: true, email: String(row.email) };
  }
  let seatedOwner = null;
  if (plan.action === "load-for-owner") {
    const named = await q(`select name from "user" where id = $1`, [real[0].id]);
    seatedOwner = { id: String(real[0].id), email: String(real[0].email), name: String(named[0]?.name || real[0].email) };
  }
  await loadSample(q, seatedOwner);
  return { ok: true, loaded: true, email: seatedOwner?.email ?? OWNER_EMAIL };
}

/**
 * @param {(text: string, params?: unknown[]) => Promise<any[]>} q
 * @param {{ id: string, email: string, name: string } | null} [seatedOwner]
 * @param {{ transaction?: boolean, quiet?: boolean }} [opts]
 */
export async function loadSample(q, seatedOwner = null, opts = {}) {
  const ownTx = opts.transaction !== false;
  const year = new Date().getUTCFullYear();
  const weekday = previousDow(2);
  const saturday = previousDow(6);
  const sunday = previousDow(0);
  const ownerId = seatedOwner?.id ?? "sample-owner";
  const ownerName = seatedOwner?.name || "Avery Chen";
  const ownerEmail = seatedOwner?.email ?? OWNER_EMAIL;
  if (ownTx) await q("begin");
  try {
    await ensureFieldTables(q);
    await ensureShopRoles(q);
    if (!seatedOwner) {
      await ensureUser(q, "sample-owner", "Avery Chen", OWNER_EMAIL);
      await q(
        `insert into shop_owner (email, source) values ($1, 'sample') on conflict (email) do nothing`,
        [OWNER_EMAIL],
      );
    }
    for (const [id, name, email] of STAFF) {
      if (id === "sample-owner") continue;
      await ensureUser(q, id, name, email);
    }
    for (const [id, name, email] of SISTER_STAFF) await ensureUser(q, id, name, email);
    const ownerEmp = await ensureEmployee(q, SHOP, ownerId, ownerName, ownerEmail, "owner");
    await ensurePersonAccess(q, ownerEmp, defaultsFor("owner"));
    for (const [id, name, email, role] of STAFF) {
      if (role === "owner") continue;
      const empId = await ensureEmployee(q, SHOP, id, name, email, role);
      await ensurePersonAccess(q, empId, defaultsFor(role));
    }
    for (const [id, name, email, role] of SISTER_STAFF) {
      const empId = await ensureEmployee(q, SISTER, id, name, email, role);
      await ensurePersonAccess(q, empId, defaultsFor(role));
    }
    for (const shop of [SHOP, SISTER]) {
      for (const [slug, label, system, defaults] of ROLES) await ensureRole(q, shop, slug, label, system, defaults);
    }
    for (const shopId of [SHOP, SISTER]) {
      await q(
        `insert into time_shop_settings (shop_id, weekend_ot) values ($1, false)
         on conflict (shop_id) do update set weekend_ot = false`,
        [shopId],
      );
    }

    const codes = [
      ["E100", "Rough-in"],
      ["E200", "Panels and gear"],
      ["E300", "Lighting"],
      ["E400", "Low voltage"],
    ];
    let firstField = null;
    let firstCode = null;
    let firstProject = null;
    const fieldIds = [];
    for (const [i, job] of JOBS.entries()) {
      const [name, client, status] = job;
      const seq = i + 1;
      const number = `H-${String(seq).padStart(4, "0")}-${year}`;
      const projectId = await ensureProject(q, {
        userId: SHOP,
        year,
        seq,
        number,
        name,
        client,
        description: `Sample job for ${COMPANY}.`,
        status,
        jobStart: utcDay(40 - i),
        pm: "Harper Lin",
        createdBy: "sample-estimator",
      });
      if (!firstProject) firstProject = projectId;
      await ensureLine(q, SHOP, projectId, 0, "Labor", "Journeyman electrician", 40 + i, "hr", 68);
      await ensureLine(q, SHOP, projectId, 1, "Material", "200A panelboard", 1, "ea", 1850);
      if (i < 4) {
        await ensureSchedule(q, SHOP, projectId, "Rough-in", utcDay(20), utcDay(5));
        await ensureSchedule(q, SHOP, projectId, "Trim", utcDay(4), utcDay(-10));
      }
      const fieldNumber = `${year}-${String(seq).padStart(4, "0")}`;
      const fieldId = await ensureFieldJob(q, {
        userId: SHOP,
        shopId: SHOP,
        number: fieldNumber,
        name,
        client,
        sourceRef: number,
        year,
        projectId,
      });
      if (!firstField) firstField = fieldId;
      fieldIds.push(fieldId);
      await q(`insert into field_my_jobs (user_id, job_id) values ($1, $2) on conflict do nothing`, [ownerId, fieldId]);
      await q(`insert into field_my_jobs (user_id, job_id) values ($1, $2) on conflict do nothing`, ["sample-foreman", fieldId]);
      if (i < 3) {
        for (const folder of ["Contract", "Drawings", "Photos", "Correspondence", "Safety"]) {
          await ensureFolder(q, fieldId, folder);
        }
      }
      let sort = 1;
      for (const [code, description] of codes) {
        const codeId = await ensureCostCode(q, fieldId, code, description, sort++);
        if (!firstCode) firstCode = { id: codeId, code };
      }
    }

    const sisterNumber = `L-0001-${year}`;
    const sisterProject = await ensureProject(q, {
      userId: SISTER,
      year,
      seq: 1,
      number: sisterNumber,
      name: "Lexington yard lights",
      client: "Lexington Yard Holdings",
      description: "Sample job on the sister shop. The Harbor & Pine owner does not see it.",
      status: "active",
      jobStart: utcDay(12),
      pm: "Lane Brooks",
      createdBy: "sample-lex-est",
    });
    await ensureLine(q, SISTER, sisterProject, 0, "Labor", "Electrician", 16, "hr", 62);
    await ensureFieldJob(q, {
      userId: SISTER,
      shopId: SISTER,
      number: `${year}-L001`,
      name: "Lexington yard lights",
      client: "Lexington Yard Holdings",
      sourceRef: sisterNumber,
      year,
      projectId: sisterProject,
    });
    await ensureProject(q, {
      userId: SISTER,
      year,
      seq: 2,
      number: `L-0002-${year}`,
      name: "Lexington barn feeders",
      client: "Lexington Yard Holdings",
      description: "Sample estimate on the sister shop.",
      status: "estimate",
      jobStart: null,
      pm: "Noah Pike",
      createdBy: "sample-lex-est",
    });

    for (const [i, est] of ESTIMATES.entries()) {
      const number = `E-${String(i + 1).padStart(4, "0")}-${year}`;
      const projectId = await ensureProject(q, {
        userId: SHOP,
        year,
        seq: 100 + i + 1,
        number,
        name: est.name,
        client: est.client,
        description: `Sample estimate for ${COMPANY}.`,
        status: "estimate",
        jobStart: null,
        pm: "Harper Lin",
        createdBy: est.by,
      });
      await ensureLine(q, SHOP, projectId, 0, "Labor", "Electrician", 24, "hr", 68);
      await ensureLine(q, SHOP, projectId, 1, "Material", "LED high-bay fixture", 12, "ea", 310);
      const rev1 = await ensureRevision(q, SHOP, projectId, 1, est.baseline, est.by, "Published sample revision.");
      if (est.sign) {
        await ensureSignoff(q, rev1, projectId, est.sign.status, est.baseline, est.sign.band, est.sign.by, est.sign.reason);
      }
      if (est.rev2) {
        await ensureRevision(q, SHOP, projectId, 2, est.rev2, est.by, "Revised sample total. Waiting on sign-off.");
      }
    }

    const codeRow = (await q(`select id from time_codes where code = 10`))[0]
      ?? (await q(`insert into time_codes (code, name, sort_order) values (10, 'Shop', 10) returning id`))[0];
    for (const [code, name, sort] of [
      [10, "Shop", 10],
      [20, "Estimating", 20],
      [40, "Field", 40],
      [50, "Supervision", 50],
    ]) {
      await q(`insert into time_codes (code, name, sort_order) values ($1, $2, $3) on conflict (code) do nothing`, [code, name, sort]);
    }
    const codeId = (await q(`select id from time_codes where code = 10`))[0]?.id ?? codeRow.id;
    await ensureTime(q, "sample-foreman", weekday, 420, 900, 8, "straight", firstProject, codeId, firstCode, firstField);
    await ensureTime(q, "sample-foreman", weekday, 900, 1020, 2, "ot", firstProject, codeId, firstCode, firstField);
    await ensureTime(q, "sample-foreman", saturday, 480, 840, 6, "ot", firstProject, codeId, firstCode, null);
    await ensureTime(q, "sample-pm", sunday, 540, 780, 4, "ot", firstProject, codeId, firstCode, null);
    await ensureLaborAssignments(q, SHOP, fieldIds, codeId);

    if (firstField && firstCode) {
      await ensureReceipt(q, SHOP, firstProject, "Harbor Electric Supply", 1240.55, utcDay(12), firstCode, "pending");
      await ensureReceipt(q, SHOP, firstProject, "Sample Lumber Yard", 860.2, utcDay(9), firstCode, "approved");
      await ensureReceipt(q, "sample-foreman", firstProject, "River City Fasteners", 186.4, utcDay(3), firstCode, "pending");
      const foreman = (await q(`select id from employees where shop_id = $1 and user_id = 'sample-foreman'`, [SHOP]))[0];
      await ensureAccountItem(q, "sample-foreman", foreman?.id ?? null, "Casey Ruiz", 64.18, utcDay(2), "pending");
      await ensureAccountItem(q, "sample-foreman", foreman?.id ?? null, "Casey Ruiz", 22.5, utcDay(8), "approved");
      const requestId = await ensureRequest(q, firstField, "sample-foreman", "PO-4418", "Harbor Electric Supply");
      await ensureMaterial(q, firstField, firstCode, "Draft pull box", "draft", null);
      await ensureMaterial(q, firstField, firstCode, "200A panelboard", "ordered", requestId);
    }

    let phone = 100;
    for (const client of [...new Set(JOBS.map((j) => j[1]).concat(ESTIMATES.map((e) => e.client)))]) {
      await ensureCustomer(q, SHOP, client, `(502) 555-${String(phone++).padStart(4, "0")}`, `ap${phone}@sample.invalid`);
    }
    await ensureCustomer(q, SISTER, "Lexington Yard Holdings", "(859) 555-0140", `ap@sample.invalid`);

    for (const [name, kind, contact, title, stage, opp, amount] of LEADS) {
      const accountId = await ensureCrmAccount(q, SHOP, name, kind, ownerId);
      await ensureCrmContact(q, SHOP, accountId, contact, title, ownerId);
      await ensureOpportunity(q, SHOP, accountId, opp, stage, amount, ownerId, ownerName);
    }
    const lexAccount = await ensureCrmAccount(q, SISTER, "Lexington Yard Holdings", "customer", "sample-lex-owner");
    await ensureOpportunity(q, SISTER, lexAccount, "Lexington barn feeders", "lead", 15000, "sample-lex-owner", "Lane Brooks");

    const stageNames = [
      ["Applied", "active"],
      ["Screen", "active"],
      ["Interview", "active"],
      ["Offer", "active"],
      ["Hired", "hired"],
      ["Rejected", "rejected"],
    ];
    for (const shop of [SHOP, SISTER]) {
      for (const [i, [name, kind]] of stageNames.entries()) {
        await q(
          `insert into recruit_stage (shop_id, name, sort_order, kind) values ($1, $2, $3, $4)
           on conflict (shop_id, name) do nothing`,
          [shop, name, i, kind],
        );
      }
    }
    await q(
      `insert into recruit_careers_site (shop_id, slug, company_name, website, enabled, show_sample)
       values ($1, 'harbor-pine', $2, '', true, false)
       on conflict (shop_id) do nothing`,
      [SHOP, COMPANY],
    );
    await q(
      `insert into recruit_careers_site (shop_id, slug, company_name, website, enabled, show_sample)
       values ($1, 'lexington-yard', 'Lexington Yard Electric', '', true, false)
       on conflict (shop_id) do nothing`,
      [SISTER],
    );
    const postings = [
      ["Journeyman electrician", "Field", "full_time", 34, 42, "open"],
      ["Project estimator", "Office", "full_time", 70000, 90000, "open"],
      ["Summer intern", "Office", "internship", 17, 17, "draft"],
      ["Service electrician", "Field", "full_time", 28, 36, "closed"],
    ];
    for (const [title, dept, type, min, max, status] of postings) {
      await ensureRecruitJob(q, SHOP, title, dept, type, min, max, status);
    }
    await ensureRecruitJob(q, SISTER, "Lexington apprentice", "Field", "full_time", 18, 22, "open");
    const stageId = async (name) => (await q(`select id from recruit_stage where shop_id = $1 and name = $2`, [SHOP, name]))[0]?.id;
    const jobId = (await q(`select id from recruit_job where shop_id = $1 and title = 'Journeyman electrician' order by id limit 1`, [SHOP]))[0]?.id;
    const people = [
      ["Priya Nand", "Applied"],
      ["Ellis Cho", "Screen"],
      ["Maren Holt", "Interview"],
      ["Chris Adeyemi", "Offer"],
      ["Jules Ferris", "Hired"],
      ["Robin Hale", "Rejected"],
    ];
    if (jobId) {
      for (const [name, stage] of people) {
        const sid = await stageId(stage);
        await ensureCandidate(q, SHOP, jobId, name, sid);
      }
    }

    await ensureChat(q, SHOP, ownerId);
    await applySampleEstimateDefaults(q);
    await ensureSampleOffices(q);
    await stampSampleShelfShops(q);

    if (ownTx) await q("commit");
  } catch (err) {
    if (ownTx) await q("rollback").catch(() => undefined);
    throw err;
  }
  if (opts.quiet) return;
  if (seatedOwner) {
    console.log(`[seed-sample] ${COMPANY} is loaded on ${seatedOwner.email}'s account (${JOBS.length} jobs, ${ESTIMATES.length} estimates, time, receipts, purchase orders, customers, leads, careers posts, chat, calendar).`);
    console.log("[seed-sample] No password was stored. The existing owner is seated on the sample shop.");
  } else {
    console.log(`[seed-sample] ${COMPANY} is loaded (${JOBS.length} jobs, ${ESTIMATES.length} estimates, time, receipts, purchase orders, customers, leads, careers posts, chat, calendar).`);
    console.log(`[seed-sample] Sample owner email: ${OWNER_EMAIL}`);
    console.log("[seed-sample] No password was stored. Seat the real owner on this shop. Either order works:");
    console.log("[seed-sample]   sudo crok admin create-owner --email <email> --confirm <email>");
    console.log("[seed-sample] If the owner was created first, run sudo crok seed-sample and the sample rows land on that account.");
    console.log("[seed-sample] If an older seed left the lists empty after create-owner, run sudo crok seed-sample again, or:");
    console.log("[seed-sample]   sudo crok admin adopt-sample --email <email> --confirm <email>");
  }
  console.log("[seed-sample] A second sample shop (Lexington) is loaded and stays separate from this owner.");
}

/**
 * Shelf rows for the sample shops were stored under the shop id (sample-owner)
 * before shop_id existed. 0115 could not see that id on employees.user_id.
 * Fill a blank shop_id when the user_id is one of the sample shop ids.
 * A database with no shelf table is left alone. Safe to run again.
 * @param {(text: string, params?: unknown[]) => Promise<any[]>} q
 */
export async function stampSampleShelfShops(q) {
  const reg = await q(`select to_regclass('public.shop_files') as name`);
  if (!reg[0]?.name) return 0;
  const rows = await q(
    `update shop_files
        set shop_id = btrim(user_id)
      where coalesce(btrim(shop_id), '') = ''
        and btrim(user_id) in ($1, $2)
      returning id`,
    [SHOP, SISTER],
  );
  return rows.length;
}

async function ensureFieldTables(q) {
  await q(`create table if not exists shop_roles (
    id serial primary key, shop_id text not null, slug text not null, label text not null,
    is_system boolean not null default false, defaults text not null default '{}', unique (shop_id, slug))`);
  await q(`create table if not exists field_folders (
    id serial primary key, job_id int not null references field_jobs(id) on delete cascade,
    name text not null, locked boolean not null default false, parent_id int)`);
  await q(`alter table field_folders add column if not exists deleted_at timestamptz`);
  await q(`create table if not exists field_my_jobs (
    user_id text not null, job_id int not null references field_jobs(id) on delete cascade, primary key (user_id, job_id))`);
  await q(`create table if not exists field_files (
    id serial primary key, job_id int not null references field_jobs(id) on delete cascade,
    folder_id int not null references field_folders(id) on delete cascade,
    filename text not null, body text not null default '', size int not null default 0,
    created_at timestamptz not null default now(), deleted_at timestamptz)`);
}

async function ensureShopRoles(q) {
  await ensureFieldTables(q);
}

async function ensureUser(q, id, name, email) {
  const have = await q(`select id from "user" where id = $1 or lower(email) = lower($2)`, [id, email]);
  if (have[0]) return;
  await q(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, true, now(), now())`,
    [id, name, email],
  );
}

async function ensureEmployee(q, shopId, userId, name, email, role) {
  const have = await q(`select id from employees where shop_id = $1 and user_id = $2`, [shopId, userId]);
  if (have[0]) return have[0].id;
  const row = await q(
    `insert into employees (shop_id, user_id, name, email, role, active) values ($1, $2, $3, $4, $5, true) returning id`,
    [shopId, userId, name, email, role],
  );
  return row[0].id;
}

async function ensureRole(q, shopId, slug, label, system, defaults) {
  await q(
    `insert into shop_roles (shop_id, slug, label, is_system, defaults) values ($1, $2, $3, $4, $5)
     on conflict (shop_id, slug) do update set
       label = excluded.label,
       is_system = excluded.is_system,
       defaults = excluded.defaults`,
    [shopId, slug, label, system, defaults],
  );
}

async function ensurePersonAccess(q, employeeId, defaultsJson) {
  const defaults = JSON.parse(defaultsJson);
  for (const [moduleId, level] of Object.entries(defaults)) {
    await q(
      `insert into employee_access (employee_id, module_id, access) values ($1, $2, $3)
       on conflict (employee_id, module_id) do update set access = excluded.access`,
      [employeeId, moduleId, level],
    );
  }
}

async function ensureProject(q, row) {
  const have = await q(`select id from projects where user_id = $1 and number = $2`, [row.userId, row.number]);
  if (have[0]) return have[0].id;
  const inserted = await q(
    `insert into projects (user_id, year, seq, number, name, client, description, status, job_start, pm_owner, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
    [row.userId, row.year, row.seq, row.number, row.name, row.client, row.description, row.status, row.jobStart, row.pm, row.createdBy],
  );
  return inserted[0].id;
}

async function ensureLine(q, userId, projectId, sort, section, description, qty, unit, cost) {
  const have = await q(
    `select id from line_items where project_id = $1 and sort_order = $2 and description = $3`,
    [projectId, sort, description],
  );
  if (have[0]) return;
  await q(
    `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, sort_order)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [userId, projectId, section, description, qty, unit, cost, sort],
  );
}

async function ensureSchedule(q, userId, projectId, name, start, finish) {
  const have = await q(`select id from schedule_items where project_id = $1 and name = $2`, [projectId, name]);
  if (have[0]) return;
  await q(
    `insert into schedule_items (user_id, project_id, name, start_on, finish_on, pct, notes)
     values ($1, $2, $3, $4, $5, 0, 'Sample calendar item')`,
    [userId, projectId, name, start, finish],
  );
}

async function ensureFieldJob(q, row) {
  const have = await q(
    `select id from field_jobs where shop_id = $1 and year = $2 and number = $3`,
    [row.shopId, row.year, row.number],
  );
  if (have[0]) return have[0].id;
  const inserted = await q(
    `insert into field_jobs (user_id, shop_id, number, name, client, industry, source_ref, source_rev, year, source_project_id)
     values ($1, $2, $3, $4, $5, 'Electrical', $6, 0, $7, $8) returning id`,
    [row.userId, row.shopId, row.number, row.name, row.client, row.sourceRef, row.year, row.projectId],
  );
  return inserted[0].id;
}

async function ensureFolder(q, jobId, name) {
  const have = await q(`select id from field_folders where job_id = $1 and name = $2 and deleted_at is null`, [jobId, name]);
  if (have[0]) return;
  await q(`insert into field_folders (job_id, name, locked) values ($1, $2, true)`, [jobId, name]);
}

async function ensureCostCode(q, fieldJobId, code, description, sort) {
  const have = await q(`select id from job_cost_codes where field_job_id = $1 and lower(code) = lower($2)`, [fieldJobId, code]);
  if (have[0]) return have[0].id;
  const inserted = await q(
    `insert into job_cost_codes (field_job_id, code, description, sort_order, created_by)
     values ($1, $2, $3, $4, 'seed-sample') returning id`,
    [fieldJobId, code, description, sort],
  );
  return inserted[0].id;
}

async function ensureRevision(q, userId, projectId, rev, baseline, publishedBy, notes) {
  const have = await q(`select id from estimate_revisions where project_id = $1 and rev = $2`, [projectId, rev]);
  if (have[0]) return have[0].id;
  const inserted = await q(
    `insert into estimate_revisions (user_id, project_id, rev, status, notes, baseline, snapshot, published_by)
     values ($1, $2, $3, 'published', $4, $5, '{}', $6) returning id`,
    [userId, projectId, rev, notes, baseline, publishedBy],
  );
  return inserted[0].id;
}

async function ensureSignoff(q, revisionId, projectId, status, amount, band, decidedBy, reason) {
  const have = await q(`select id from estimate_signoffs where revision_id = $1`, [revisionId]);
  if (have[0]) return;
  await q(
    `insert into estimate_signoffs (revision_id, project_id, status, amount, band_from, decided_by, reason)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [revisionId, projectId, status, amount, band, decidedBy, reason],
  );
}

async function ensureTime(q, userId, workDate, inMin, outMin, hours, pay, projectId, codeId, cost, fieldJobId = null) {
  const have = await q(
    `select id, field_job_id from time_segments where user_id = $1 and work_date = $2 and in_min = $3 and pay = $4`,
    [userId, workDate, inMin, pay],
  );
  if (have[0]) {
    if (fieldJobId && have[0].field_job_id == null) {
      await q(`update time_segments set field_job_id = $2 where id = $1`, [have[0].id, fieldJobId]);
    }
    return;
  }
  await q(
    `insert into time_segments (user_id, work_date, in_min, out_min, hours, pay, charge, project_id, code_id, cost_code_id, cost_code, field_job_id, note)
     values ($1, $2, $3, $4, $5, $6, 'job', $7, $8, $9, $10, $11, $12)`,
    [userId, workDate, inMin, outMin, hours, pay, projectId, codeId, cost?.id ?? null, cost?.code ?? "", fieldJobId, pay === "ot" && (workDate === previousDow(6) || workDate === previousDow(0)) ? "Sample weekend hours" : pay === "ot" ? "Sample overtime" : "Sample straight time"],
  );
}

function recentWeekday() {
  for (let i = 1; i <= 7; i++) {
    const iso = utcDay(i);
    const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
    if (dow >= 1 && dow <= 5) return iso;
  }
  return utcDay(1);
}

/** Harbor & Pine assignments only. Sister shop rows are never written here. */
async function ensureLaborAssignments(q, shopId, fieldIds, codeId) {
  const table = await q(`select to_regclass('resource_assignments')::text as t`);
  if (!table[0]?.t || !fieldIds.length) {
    console.log("[seed-sample] Ensured 0 sample assignments.");
    return;
  }
  const people = await q(`select id, user_id from employees where shop_id = $1`, [shopId]);
  const byUser = new Map(people.map((row) => [row.user_id, row.id]));
  // No owner row. On a live install the owner seat is the real person, and
  // sample assignments must never be written onto them.
  const plan = [
    ["sample-foreman", 0, utcDay(10), utcDay(-28), 100, "Lead on the clinic"],
    ["sample-foreman", 3, utcDay(0), utcDay(-21), 80, "Also covering the hall"],
    ["sample-pm", 1, utcDay(14), utcDay(-35), 100, "Lobby through trim"],
    ["sample-estimator", 4, utcDay(-1), utcDay(-42), 100, "Panel schedule starts tomorrow"],
    ["sample-chief", 2, utcDay(-7), utcDay(-49), 100, "Bay lighting next week"],
  ];
  let ensured = 0;
  for (const [userId, index, start, end, pct, note] of plan) {
    const employeeId = byUser.get(userId);
    const jobId = fieldIds[index];
    if (!employeeId || !jobId) continue;
    const existing = await q(
      `select id from resource_assignments
        where shop_id = $1 and employee_id = $2 and field_job_id = $3 and created_by = 'seed-sample' and note = $4`,
      [shopId, employeeId, jobId, note],
    );
    if (existing[0]) {
      await q(
        `update resource_assignments
            set start_date = $2::date, end_date = $3::date, allocation_pct = $4, updated_by = 'seed-sample', updated_at = now()
          where id = $1`,
        [existing[0].id, start, end, pct],
      );
    } else {
      await q(
        `insert into resource_assignments (
           shop_id, resource_kind, employee_id, field_job_id, cost_code_id,
           start_date, end_date, allocation_pct, note, is_test, created_by, updated_by
         )
         select $1, 'person', $2, f.id,
                (select id from job_cost_codes where field_job_id = f.id order by sort_order, id limit 1),
                $3::date, $4::date, $5, $6,
                coalesce((to_jsonb(f) ->> 'is_test')::boolean, false),
                'seed-sample', 'seed-sample'
           from field_jobs f
          where f.id = $7 and f.shop_id = $1`,
        [shopId, employeeId, start, end, pct, note, jobId],
      );
    }
    ensured += 1;
  }
  console.log(`[seed-sample] Ensured ${ensured} sample assignments.`);
  const openJob = fieldIds[5];
  if (codeId && openJob && byUser.get("sample-estimator")) {
    const day = recentWeekday();
    const have = await q(
      `select id from time_segments where user_id = 'sample-estimator' and work_date = $1 and note = 'Sample clock, not booked'`,
      [day],
    );
    if (!have[0]) {
      await q(
        `insert into time_segments (user_id, work_date, in_min, out_min, hours, pay, charge, code_id, field_job_id, note)
         values ('sample-estimator', $1, 480, 780, 5, 'straight', 'job', $2, $3, 'Sample clock, not booked')`,
        [day, codeId, openJob],
      );
    }
  }
}

async function backfillSampleLabor(q) {
  const table = await q(`select to_regclass('resource_assignments')::text as t`);
  if (!table[0]?.t) return;
  const year = new Date().getUTCFullYear();
  const jobs = await q(
    `select id from field_jobs
      where shop_id = $1 and year = $2 and number ~ '^[0-9]{4}-[0-9]{4}$'
      order by number`,
    [SHOP, year],
  );
  const code = await q(`select id from time_codes where code = 10`);
  await ensureLaborAssignments(q, SHOP, jobs.map((row) => row.id), code[0]?.id ?? null);
}

async function ensureReceipt(q, userId, projectId, vendor, amount, spentOn, cost, status) {
  const have = await q(
    `select id from expense_items where user_id = $1 and project_id = $2 and vendor = $3 and amount = $4`,
    [userId, projectId, vendor, amount],
  );
  if (have[0]) return;
  await q(
    `insert into expense_items (user_id, project_id, vendor, amount, spent_on, cost_code, job_cost_code_id, notes, approval_status)
     values ($1, $2, $3, $4, $5, $6, $7, 'Sample receipt', $8)`,
    [userId, projectId, vendor, amount, spentOn, cost.code, cost.id, status],
  );
}

async function ensureAccountItem(q, userId, employeeId, person, amount, spentOn, status) {
  const have = await q(
    `select id from account_items where user_id = $1 and person_name = $2 and amount = $3`,
    [userId, person, amount],
  );
  if (have[0]) return;
  await q(
    `insert into account_items (user_id, employee_id, person_name, category, amount, spent_on, notes, approval_status)
     values ($1, $2, $3, 'reimbursement', $4, $5, 'Sample expense', $6)`,
    [userId, employeeId, person, amount, spentOn, status],
  );
}

async function ensureRequest(q, fieldJobId, requestedBy, orderRef, vendor) {
  const have = await q(`select id from purchase_requests where field_job_id = $1 and order_ref = $2`, [fieldJobId, orderRef]);
  if (have[0]) return have[0].id;
  // The sample order is a real PO: the project manager's approval is recorded.
  // Never insert ordered (or any fulfillment status) with approved_by left null.
  const inserted = await q(
    `insert into purchase_requests (field_job_id, status, note, requested_by, order_ref, vendor, ordered_by, approved_by, approved_at)
     values ($1, 'ordered', 'Sample purchase order', $2, $3, $4, $2, 'sample-pm', now()) returning id`,
    [fieldJobId, requestedBy, orderRef, vendor],
  );
  return inserted[0].id;
}

async function ensureMaterial(q, fieldJobId, cost, description, status, requestId) {
  const have = await q(
    `select id from job_materials where field_job_id = $1 and description = $2`,
    [fieldJobId, description],
  );
  if (have[0]) return;
  await q(
    `insert into job_materials (field_job_id, description, unit, qty, unit_cost, cost_code_id, cost_code, status, request_id, created_by)
     values ($1, $2, 'ea', 1, 1850, $3, $4, $5, $6, 'seed-sample')`,
    [fieldJobId, description, cost.id, cost.code, status, requestId],
  );
}

async function ensureCustomer(q, shopId, name, phone, email) {
  const have = await q(`select id from acct_customers where shop_id = $1 and lower(name) = lower($2)`, [shopId, name]);
  if (have[0]) return have[0].id;
  const inserted = await q(
    `insert into acct_customers (shop_id, name, email, address) values ($1, $2, $3, $4) returning id`,
    [shopId, name, email, `${phone} sample street`],
  );
  return inserted[0].id;
}

async function ensureCrmAccount(q, shopId, name, kind, createdBy) {
  const have = await q(`select id from crm_accounts where shop_id = $1 and lower(name) = lower($2)`, [shopId, name]);
  if (have[0]) return have[0].id;
  const inserted = await q(
    `insert into crm_accounts (shop_id, name, kind, industry, phone, is_demo, created_by)
     values ($1, $2, $3, 'Electrical', '(502) 555-0100', false, $4) returning id`,
    [shopId, name, kind, createdBy],
  );
  return inserted[0].id;
}

async function ensureCrmContact(q, shopId, accountId, name, title, createdBy) {
  const have = await q(`select id from crm_contacts where shop_id = $1 and account_id = $2 and lower(name) = lower($3)`, [shopId, accountId, name]);
  if (have[0]) return;
  await q(
    `insert into crm_contacts (shop_id, account_id, name, title, email, phone, is_demo, created_by)
     values ($1, $2, $3, $4, $5, '(502) 555-0199', false, $6)`,
    [shopId, accountId, name, title, `${name.split(" ")[0].toLowerCase()}@sample.invalid`, createdBy],
  );
}

async function ensureOpportunity(q, shopId, accountId, name, stage, amount, ownerId, ownerName) {
  const have = await q(`select id from crm_opportunities where shop_id = $1 and account_id = $2 and name = $3`, [shopId, accountId, name]);
  if (have[0]) return;
  await q(
    `insert into crm_opportunities (shop_id, account_id, name, stage, amount, trade, source, owner_user_id, owner_name, is_demo)
     values ($1, $2, $3, $4, $5, 'Electrical', 'sample', $6, $7, false)`,
    [shopId, accountId, name, stage, amount, ownerId, ownerName],
  );
}

async function ensureRecruitJob(q, shopId, title, dept, type, min, max, status) {
  const have = await q(`select id from recruit_job where shop_id = $1 and title = $2`, [shopId, title]);
  if (have[0]) return have[0].id;
  const inserted = await q(
    `insert into recruit_job (
       shop_id, title, department, location, state, remote, employment_type,
       pay_min, pay_max, show_pay, description, status, posted_at, is_demo, created_by
     ) values (
       $1, $2, $3, 'Louisville, KY', 'KY', 'onsite', $4,
       $5, $6, true, 'Sample posting for a new CROK install.', $7,
       case when $7 = 'open' then now() end, false, 'seed-sample'
     ) returning id`,
    [shopId, title, dept, type, min, max, status],
  );
  return inserted[0].id;
}

async function ensureCandidate(q, shopId, jobId, name, stageId) {
  const email = `${name.split(" ")[0].toLowerCase()}@sample.invalid`;
  let candidate = (await q(`select id from recruit_candidate where shop_id = $1 and lower(email) = lower($2)`, [shopId, email]))[0];
  if (!candidate) {
    candidate = (await q(
      `insert into recruit_candidate (shop_id, name, email, phone, source, is_demo, created_by)
       values ($1, $2, $3, '(502) 555-0170', 'sample', false, 'seed-sample') returning id`,
      [shopId, name, email],
    ))[0];
  }
  const have = await q(`select id from recruit_application where job_id = $1 and candidate_id = $2`, [jobId, candidate.id]);
  if (have[0]) return;
  await q(
    `insert into recruit_application (shop_id, job_id, candidate_id, stage_id) values ($1, $2, $3, $4)`,
    [shopId, jobId, candidate.id, stageId],
  );
}

async function ensureChat(q, shopId, ownerId) {
  const have = await q(`select id from chat_conversations where shop_id = $1 and title = 'Field desk'`, [shopId]);
  if (have[0]) return;
  const group = (await q(
    `insert into chat_conversations (shop_id, kind, title, created_by) values ($1, 'group', 'Field desk', $2) returning id`,
    [shopId, ownerId],
  ))[0];
  for (const userId of [ownerId, "sample-foreman", "sample-estimator", "sample-pm"]) {
    await q(`insert into chat_members (conversation_id, user_id) values ($1, $2) on conflict do nothing`, [group.id, userId]);
  }
  await q(
    `insert into chat_messages (conversation_id, user_id, body) values
       ($1, $2, 'Clinic rough-in is on the second floor today.'),
       ($1, $3, 'Copy. I will charge the panel receipt to E200.')`,
    [group.id, "sample-foreman", ownerId],
  );
  const direct = (await q(
    `insert into chat_conversations (shop_id, kind, title, created_by) values ($1, 'direct', '', $2) returning id`,
    [shopId, ownerId],
  ))[0];
  await q(`insert into chat_members (conversation_id, user_id) values ($1, $2), ($1, $3)`, [direct.id, ownerId, "sample-foreman"]);
  await q(
    `insert into chat_messages (conversation_id, user_id, body) values ($1, $2, 'Panel is on site. I put the weekend hours on Saturday.')`,
    [direct.id, "sample-foreman"],
  );
}

function parseSeedArgs(argv) {
  let replace = false;
  let confirm = "";
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--replace") replace = true;
    else if (arg === "--confirm") {
      confirm = argv[++i] ?? "";
      if (!confirm || confirm.startsWith("--")) return { error: "Pass --confirm <owner email>. Nothing was changed." };
    } else if (arg.startsWith("--confirm=")) confirm = arg.slice("--confirm=".length);
    else return { error: `Unknown argument: ${arg}. Nothing was changed.` };
  }
  if (replace && !confirm.trim()) return { error: "Pass --confirm <owner email> to replace the sample company. Nothing was changed." };
  if (confirm && !replace) return { error: "--confirm is only used with --replace. Nothing was changed." };
  return { replace, confirm };
}

function invokedDirectly() {
  const arg = process.argv[1];
  if (!arg) return false;
  return import.meta.url === pathToFileURL(resolve(arg)).href;
}

if (invokedDirectly()) {
  const parsed = parseSeedArgs(process.argv);
  if (parsed.error) {
    console.error(`[seed-sample] ${parsed.error}`);
    process.exit(2);
  }
  const databaseUrl = databaseUrlForClient(process.env);
  if (!databaseUrl || !/^(postgres|postgresql):\/\//i.test(databaseUrl)) {
    console.error("[seed-sample] DATABASE_URL is not set. Run: sudo crok setup db");
    process.exit(1);
  }
  const client = new pg.Client(pgClientOptions(databaseUrl));
  await client.connect();
  const q = async (text, params = []) => (await client.query(text, params)).rows;
  try {
    const result = await seedSample(q, process.env, parsed);
    if (!result.ok) {
      console.error(`[seed-sample] ${result.message}`);
      process.exitCode = 1;
    } else if (result.skipped) {
      console.log(`[seed-sample] ${result.skipped}`);
    }
  } catch (err) {
    await q("rollback").catch(() => undefined);
    console.error("[seed-sample] failed:", err?.message || err);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
