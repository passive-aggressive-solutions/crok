#!/usr/bin/env node
/**
 * CROK demo seed: clearly fake sample company "Acme Demo Builders" (all *.demo.crok.invalid).
 * Runs after migrations on an EMPTY demo database (see reset.mjs). Refuses Neon/production.
 *
 *   CROK_DEMO_MODE=1 DATABASE_URL=postgres://crok_demo@127.0.0.1/crok_demo \
 *     node --experimental-strip-types scripts/demo/seed.mjs
 */
import pg from "pg";
import { pgClientOptions } from "../db-ca.mjs";
import { DEMO_ACCESS, DEMO_OWNER_EMAIL, DEMO_ROLE, DEMO_ROLE_LABEL, DEMO_SHOP_ID, assertDemoSafe, isDemoMode } from "../../src/lib/demo/demo-core.ts";
import { applySampleEstimateDefaults } from "../sample-estimate-defaults.mjs";

if (!isDemoMode()) {
  console.error("[demo-seed] CROK_DEMO_MODE=1 is required.");
  process.exit(2);
}
assertDemoSafe();

const SHOP = DEMO_SHOP_ID;
const YEAR = new Date().getFullYear();
const pad = (n) => String(n).padStart(6, "0");

/** Same industry folder layout the Job screen creates (src/lib/field-jobs.ts foldersForIndustry). */
const LOCKED = ["Contract", "Drawings", "Photos", "Correspondence", "Safety", "From storage"];
const EXTRA = {
  Electrical: [["Panel schedules", true], ["One-lines", false], ["Submittals", false]],
  Mechanical: [["Equipment schedules", true], ["Balancing", false], ["Startup", false]],
  General: [["Daily reports", true], ["RFIs", false], ["Closeout", false]],
};

const JOBS = [
  {
    name: "Riverside Clinic Tenant Fit-out", client: "Northwind Medical (demo)", industry: "Electrical",
    codes: [["E-100", "Rough-in"], ["E-200", "Panels and gear"], ["E-300", "Lighting"]],
    lines: [["Labor", "Journeyman electrician", 120, "hr", 68], ["Material", "200A panelboard", 2, "ea", 1850], ["Material", "LED troffer 2x4", 64, "ea", 92]],
    receipts: [["Demo Electric Supply", 1240.55, "E-200"], ["Sample Hardware Co", 186.2, "E-100"]],
    invoice: 18500,
  },
  {
    name: "Harbor Warehouse RTU Replacement", client: "Contoso Logistics (demo)", industry: "Mechanical",
    codes: [["M-10", "Demo and rigging"], ["M-20", "Equipment set"], ["M-30", "Startup and TAB"]],
    lines: [["Labor", "Pipefitter", 80, "hr", 72], ["Material", "15-ton rooftop unit", 2, "ea", 14200], ["Subcontract", "Crane pick", 1, "ls", 3200]],
    receipts: [["Example Crane Rental", 3200, "M-10"], ["Demo HVAC Parts", 642.1, "M-20"]],
    invoice: 42000,
  },
  {
    name: "Maple Street Office Refresh", client: "Fabrikam Properties (demo)", industry: "General",
    codes: [["G-01", "General conditions"], ["G-02", "Drywall and paint"], ["G-03", "Flooring"]],
    lines: [["Labor", "Carpenter", 60, "hr", 58], ["Material", "Drywall 4x8 sheets", 140, "ea", 16], ["Material", "LVP flooring", 2200, "sf", 3.4]],
    receipts: [["Sample Lumber Yard", 2318.4, "G-02"]],
    invoice: 9800,
  },
];

const STAFF = [
  ["Avery Owner (demo)", DEMO_OWNER_EMAIL, "owner"],
  ["Jordan Estimator (demo)", "jordan@demo.crok.invalid", "estimator"],
  ["Casey Foreman (demo)", "casey@demo.crok.invalid", "viewer"],
  ["Morgan Books (demo)", "morgan@demo.crok.invalid", "admin"],
];

const client = new pg.Client(pgClientOptions(process.env.DATABASE_URL));
await client.connect();
const q = async (text, params = []) => (await client.query(text, params)).rows;

try {
  await q("begin");

  await q(
    `insert into "user" (id, name, email, "emailVerified") values ($1, 'Avery Owner (demo)', $2, true)
     on conflict (id) do nothing`,
    [SHOP, DEMO_OWNER_EMAIL],
  );
  for (const [name, email, role] of STAFF) {
    await q(
      `insert into employees (shop_id, user_id, name, email, role, active) values ($1, $2, $3, $4, $5, true)`,
      [SHOP, role === "owner" ? SHOP : null, name, email, role],
    );
  }
  // Created on demand by src/lib/access.ts; same shape here.
  await q(`create table if not exists shop_roles (
    id serial primary key, shop_id text not null, slug text not null, label text not null,
    is_system boolean not null default false, defaults text not null default '{}', unique (shop_id, slug))`);
  await q(
    `insert into shop_roles (shop_id, slug, label, is_system, defaults) values ($1, $2, $3, false, $4)
     on conflict (shop_id, slug) do update set defaults = excluded.defaults`,
    [SHOP, DEMO_ROLE, DEMO_ROLE_LABEL, JSON.stringify(DEMO_ACCESS)],
  );

  // Job screen tables are created on demand by the app; create the same shape here.
  await q(`create table if not exists field_jobs (
    id serial primary key, user_id text not null, number text not null, name text not null,
    client text not null default '', industry text not null default 'General', source_ref text not null default '',
    source_rev int not null default 0, snapshot text not null default '{}', created_at timestamptz not null default now(), year int)`);
  await q(`create table if not exists field_folders (
    id serial primary key, job_id int not null references field_jobs(id) on delete cascade, name text not null,
    locked boolean not null default false, parent_id int)`);
  await q(`create table if not exists field_my_jobs (
    user_id text not null, job_id int not null references field_jobs(id) on delete cascade, primary key (user_id, job_id))`);
  await q(`create table if not exists field_files (
    id serial primary key, job_id int not null references field_jobs(id) on delete cascade,
    folder_id int not null references field_folders(id) on delete cascade, filename text not null,
    body text not null default '', size int not null default 0, created_at timestamptz not null default now(),
    content_type text not null default 'text/plain', data bytea, locked_by text, locked_at timestamptz,
    created_by text not null default '', shelf_id int)`);
  for (const t of ["field_folders", "field_files"]) {
    await q(`alter table ${t} add column if not exists deleted_at timestamptz`);
    await q(`alter table ${t} add column if not exists deleted_by text`);
    await q(`alter table ${t} add column if not exists trash_batch text`);
    await q(`alter table ${t} add column if not exists trash_root boolean not null default false`);
  }

  // Accounting: chart, settings, vendors, customers.
  await q(
    `insert into acct_accounts (shop_id, code, name, type, subtype, sort_order)
     select $1, code, name, type, subtype, sort_order from acct_coa_template on conflict do nothing`,
    [SHOP],
  );
  await q(`insert into acct_settings (shop_id, basis, retainage_ar_pct, labor_burden_pct) values ($1, 'accrual', 10, 32)
           on conflict (shop_id) do nothing`, [SHOP]);
  const acct = new Map((await q(`select id, code from acct_accounts where shop_id = $1`, [SHOP])).map((r) => [r.code, r.id]));
  const A = (code) => {
    const id = acct.get(code);
    if (!id) throw new Error(`demo seed: account ${code} missing from chart template`);
    return id;
  };

  const entry = async (date, memo, source, lines) => {
    const [j] = await q(
      `insert into acct_journal (shop_id, entry_date, memo, source_type, source_id, posted_by) values ($1, $2, $3, $4, $5, 'demo-seed') returning id`,
      [SHOP, date, memo, source[0], source[1]],
    );
    for (const l of lines) {
      await q(
        `insert into acct_journal_lines (journal_id, shop_id, account_id, debit, credit, project_id, cost_code_id, vendor_id, customer_id, memo)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [j.id, SHOP, A(l.code), l.debit ?? 0, l.credit ?? 0, l.projectId ?? null, l.costCodeId ?? null, l.vendorId ?? null, l.customerId ?? null, memo],
      );
    }
  };

  const day = (offset) => {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    return d.toISOString().slice(0, 10);
  };

  await entry(day(60), "Opening balance: owner investment (demo)", ["opening", "equity"], [
    { code: "1000", debit: 50000 },
    { code: "3000", credit: 50000 },
  ]);

  let seq = 0;
  for (const job of JOBS) {
    seq += 1;
    const ref = `${pad(seq)}-${YEAR}`;
    const [p] = await q(
      `insert into projects (user_id, year, seq, number, name, client, description, status, job_start, pm_owner)
       values ($1, $2, $3, $4, $5, $6, 'Sample estimate for the CROK demo.', 'job', $7, 'Avery')
       returning id`,
      [SHOP, YEAR, seq, ref, job.name, job.client, day(45)],
    );
    let sort = 0;
    for (const [section, description, qty, unit, cost] of job.lines) {
      await q(
        `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, sort_order) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [SHOP, p.id, section, description, qty, unit, cost, sort++],
      );
    }

    const [fj] = await q(
      `insert into field_jobs (user_id, number, name, client, industry, source_ref, year) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [SHOP, `${YEAR}-${pad(seq)}`, job.name, job.client, job.industry, ref, YEAR],
    );
    await q(`insert into field_my_jobs (user_id, job_id) values ($1, $2) on conflict do nothing`, [SHOP, fj.id]);
    const folderIds = {};
    for (const [name, locked] of [...LOCKED.map((n) => [n, true]), ...EXTRA[job.industry]]) {
      const [f] = await q(`insert into field_folders (job_id, name, locked) values ($1, $2, $3) returning id`, [fj.id, name, locked]);
      folderIds[name] = f.id;
    }
    const note = `Sample file for the CROK demo (${job.name}). Not a real document.\n`;
    await q(
      `insert into field_files (job_id, folder_id, filename, body, size, created_by) values ($1, $2, 'Scope of work (demo).txt', $3, $4, 'demo-seed')`,
      [fj.id, folderIds.Contract, note, note.length],
    );

    const codeIds = {};
    const [tbd] = await q(
      `insert into job_cost_codes (field_job_id, code, description, sort_order, is_default, created_by) values ($1, 'TBD', 'To be determined', 0, true, 'demo-seed') returning id`,
      [fj.id],
    );
    codeIds.TBD = tbd.id;
    let cs = 1;
    for (const [code, description] of job.codes) {
      const [c] = await q(
        `insert into job_cost_codes (field_job_id, code, description, sort_order, created_by) values ($1, $2, $3, $4, 'demo-seed') returning id`,
        [fj.id, code, description, cs++],
      );
      codeIds[code] = c.id;
    }

    const [cust] = await q(`insert into acct_customers (shop_id, name, email) values ($1, $2, $3) returning id`, [
      SHOP, job.client, `ap@${job.client.split(" ")[0].toLowerCase()}.demo.crok.invalid`,
    ]);
    for (const [vendor, amount, code] of job.receipts) {
      let [v] = await q(`select id from acct_vendors where shop_id = $1 and name = $2`, [SHOP, vendor]);
      if (!v) [v] = await q(`insert into acct_vendors (shop_id, name) values ($1, $2) returning id`, [SHOP, vendor]);
      const [x] = await q(
        `insert into expense_items (user_id, project_id, vendor, amount, spent_on, cost_code, job_cost_code_id, notes)
         values ($1, $2, $3, $4, $5, $6, $7, 'Sample receipt (demo)') returning id`,
        [SHOP, p.id, vendor, amount, day(20), code, codeIds[code]],
      );
      await entry(day(20), `Receipt: ${vendor}`, ["receipt", String(x.id)], [
        { code: "5100", debit: amount, projectId: p.id, costCodeId: codeIds[code], vendorId: v.id },
        { code: "2050", credit: amount, projectId: p.id, vendorId: v.id },
      ]);
    }
    await entry(day(15), `Progress invoice: ${job.name}`, ["demo-invoice", ref], [
      { code: "1100", debit: job.invoice, projectId: p.id, customerId: cust.id },
      { code: "4000", credit: job.invoice, projectId: p.id, customerId: cust.id },
    ]);
    if (seq !== 2) {
      await entry(day(5), `Customer payment: ${job.client}`, ["demo-payment", ref], [
        { code: "1000", debit: job.invoice, customerId: cust.id },
        { code: "1100", credit: job.invoice, customerId: cust.id },
      ]);
    }

    const [acc] = await q(
      `insert into crm_accounts (shop_id, name, kind, industry, phone, notes, is_demo, created_by) values ($1, $2, 'customer', $3, '555-0100', 'Sample CRM account (demo).', true, $1) returning id`,
      [SHOP, job.client, job.industry],
    );
    const [con] = await q(
      `insert into crm_contacts (shop_id, account_id, name, title, email, phone, is_demo, created_by) values ($1, $2, $3, 'Project manager', $4, '555-0101', true, $1) returning id`,
      [SHOP, acc.id, `Sam Sample ${seq} (demo)`, `sam${seq}@demo.crok.invalid`],
    );
    await q(
      `insert into crm_opportunities (shop_id, account_id, contact_id, name, stage, amount, probability, owner_user_id, owner_name, job_number, is_demo)
       values ($1, $2, $3, $4, 'won', $5, 100, $1, 'Avery', $6, true)`,
      [SHOP, acc.id, con.id, job.name, job.invoice, ref],
    );
  }

  const [lead] = await q(
    `insert into crm_accounts (shop_id, name, kind, industry, is_demo, created_by) values ($1, 'Tailspin Schools (demo)', 'prospect', 'General', true, $1) returning id`,
    [SHOP],
  );
  const [bid] = await q(
    `insert into projects (user_id, year, seq, number, name, client, description, status)
     values ($1, $2, 4, $3, 'Gym lighting retrofit (demo)', 'Tailspin Schools (demo)', 'Open sample bid - edit freely.', 'estimate') returning id`,
    [SHOP, YEAR, `${pad(4)}-${YEAR}`],
  );
  for (const [i, [section, description, qty, unit, cost]] of [
    ["Labor", "Electrician", 96, "hr", 68],
    ["Material", "LED high-bay fixture", 48, "ea", 310],
    ["Equipment", "Scissor lift rental", 2, "wk", 650],
  ].entries()) {
    await q(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, sort_order) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [SHOP, bid.id, section, description, qty, unit, cost, i],
    );
  }
  await q(
    `insert into crm_opportunities (shop_id, account_id, name, stage, amount, probability, owner_user_id, owner_name, is_demo)
     values ($1, $2, 'Gym lighting retrofit (demo)', 'quoted', 27500, 40, $1, 'Avery', true)`,
    [SHOP, lead.id],
  );

  // Recruit (phase 1): default hiring stages and a few fake openings, all marked is_demo.
  for (const [i, [name, kind]] of [["Applied", "active"], ["Screen", "active"], ["Interview", "active"], ["Offer", "active"], ["Hired", "hired"], ["Rejected", "rejected"]].entries()) {
    await q(`insert into recruit_stage (shop_id, name, sort_order, kind) values ($1, $2, $3, $4) on conflict (shop_id, name) do nothing`, [SHOP, name, i, kind]);
  }
  const staffId = async (email) => (await q(`select id from employees where shop_id = $1 and email = $2 limit 1`, [SHOP, email]))[0]?.id ?? null;
  const jordan = await staffId("jordan@demo.crok.invalid");
  const casey = await staffId("casey@demo.crok.invalid");
  for (const [title, dept, type, min, max, status, owner, interviewers, desc] of [
    ["Journeyman Electrician (demo)", "Field", "full_time", 34, 42, "open", jordan, [casey], "Commercial tenant fit-outs. Valid journeyman license required. Fake listing."],
    ["Project Estimator (demo)", "Office", "full_time", 70000, 90000, "open", jordan, [], "Takeoffs and bids for electrical and mechanical work. Fake listing."],
    ["HVAC Apprentice (demo)", "Field", "full_time", 18, 24, "draft", null, [], "Entry level. We train. Fake listing."],
    ["Summer Intern (demo)", "Office", "internship", 17, 17, "closed", null, [], "Closed sample listing."],
  ]) {
    const [job] = await q(
      `insert into recruit_job (shop_id, title, department, location, employment_type, pay_min, pay_max, description, status, owner_employee_id, posted_at, closed_at, is_demo, created_by)
       values ($1, $2, $3, 'Springfield (demo)', $4, $5, $6, $7, $8, $9,
               case when $8 <> 'draft' then now() - interval '10 days' end, case when $8 = 'closed' then now() - interval '2 days' end, true, 'demo-seed')
       returning id`,
      [SHOP, title, dept, type, min, max, desc, status, owner],
    );
    for (const e of interviewers.filter(Boolean)) {
      await q(`insert into recruit_job_interviewer (job_id, employee_id) values ($1, $2) on conflict do nothing`, [job.id, e]);
    }
  }

  await applySampleEstimateDefaults(q);

  await q("commit");
  const [bal] = await q(
    `select coalesce(sum(debit),0)::text as d, coalesce(sum(credit),0)::text as c from acct_journal_lines where shop_id = $1`,
    [SHOP],
  );
  console.log(`[demo-seed] seeded ${JOBS.length} jobs; journal debits ${bal.d} = credits ${bal.c}`);
} catch (err) {
  await q("rollback").catch(() => undefined);
  console.error("[demo-seed] failed:", err);
  process.exitCode = 1;
} finally {
  await client.end();
}
