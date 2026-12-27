import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { applySampleEstimateDefaults, splitSql } from "../../scripts/sample-estimate-defaults.mjs";
import { placeholderLaborRate } from "./sample-labor-rates.ts";

const sqlPath = join(import.meta.dirname, "..", "..", "migrations", "0097_sample_estimate_defaults.sql");
const sqlText = readFileSync(sqlPath, "utf8");

const RATE_CASES: [string, number | null][] = [
  ["Project Manager", 115],
  ["project manager", 115],
  ["Project-Manager", 115],
  ["Estimator", 95],
  ["Chief Estimator", 95],
  ["Engineer", 125],
  ["Superintendent", 105],
  ["Foreman", 90],
  ["Foreman OT", 90],
  ["Journeyman", 80],
  ["Journeyman electrician", 80],
  ["Electrician", 80],
  ["Plumber", 80],
  ["Welder", 80],
  ["Pipefitter", 80],
  ["Apprentice", 50],
  ["Helper", 42],
  ["Laborer", 42],
  ["Operator", null],
  ["Programmer", 110],
  ["PLC tech", 110],
  ["Drafter", 75],
  ["CAD", 75],
  ["Per diem", null],
  ["per-diem", null],
  ["Travel in", null],
  ["Weekend travel", null],
  ["Carpenter", null],
  ["Electrical", null],
  ["Plumbing", null],
  ["HVAC Tech", null],
  ["Cascade", null],
];

const DEFAULT_BANDS = [
  { from: 25000, roles: ["project_manager", "chief_estimator"], people: [] },
  { from: 100000, roles: ["owner", "admin"], people: [] },
];

type Q = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

describe("sample estimating defaults", () => {
  it("keeps the migration number free of 0096 and does not remove rows", () => {
    assert.match(sqlText, /0097/);
    assert.match(sqlText, /sample-owner/);
    assert.match(sqlText, /sample-lexington/);
    assert.match(sqlText, /demo-shop-owner/);
    assert.match(sqlText, /@sample\.invalid/);
    assert.doesNotMatch(sqlText, /0096_mfa/);
    assert.doesNotMatch(sqlText, /\bBOSS\b/);
    assert.doesNotMatch(sqlText, /delete\s+from\s+(?!_crok)/i);
    assert.doesNotMatch(sqlText, /update\s+employee_access/i);
    assert.doesNotMatch(sqlText, /user_id in\s*\(\s*'sample-/i);
    assert.equal(splitSql(sqlText).length > 5, true);
    const seed = readFileSync(join(import.meta.dirname, "..", "..", "scripts", "seed-sample.mjs"), "utf8");
    assert.match(seed, /applySampleEstimateDefaults/);
    const tabs = readFileSync(join(import.meta.dirname, "tab-items.ts"), "utf8");
    assert.match(tabs, /placeholderLaborRate/);
    assert.match(tabs, /isSampleOrDemoShop/);
  });

  it("names the same labor rates the migration applies", () => {
    for (const [name, rate] of RATE_CASES) {
      assert.equal(placeholderLaborRate(name), rate, name);
    }
  });
});

describe("migration 0097", () => {
  let db: PGlite;
  let q: Q;

  before(async () => {
    db = new PGlite();
    await db.exec(`
      create table "user" (
        id text primary key,
        name text not null default '',
        email text not null default ''
      );
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table employee_access (
        employee_id int not null,
        module_id text not null,
        access text not null default 'none',
        primary key (employee_id, module_id)
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        name text not null default ''
      );
      create table terms_docs (
        id serial primary key,
        user_id text not null,
        title text not null,
        body text not null default '',
        is_default boolean not null default false,
        updated_at timestamptz not null default now()
      );
      create table tab_items (
        id serial primary key,
        user_id text not null,
        section text not null default 'Labor',
        name text not null,
        unit_cost double precision not null default 85
      );
      create table print_logos (
        id serial primary key,
        user_id text not null,
        name text not null,
        is_default boolean not null default false
      );
      create table print_prefs (
        user_id text primary key,
        overhead_pct double precision not null default 0.10,
        profit_pct double precision not null default 0.15,
        tax_pct double precision not null default 0.0825,
        tax_exempt boolean not null default false,
        print_show_parts boolean not null default true,
        print_show_notes boolean not null default true,
        print_show_sigs boolean not null default true,
        print_valid_days int not null default 30,
        terms_id int,
        print_logo_id int
      );
      create table company (
        id int primary key,
        name text not null default '',
        shop_id text not null default ''
      );
      create table approval_settings (
        shop_id text primary key,
        enabled boolean not null default true,
        timesheets boolean not null default true,
        receipts boolean not null default true,
        updated_by text not null default '',
        updated_at timestamptz not null default now(),
        estimates boolean not null default true,
        estimate_bands jsonb not null default '[]'::jsonb
      );
      create table recruit_careers_site (
        shop_id text primary key,
        company_name text not null default ''
      );
    `);
    q = async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows as Record<string, unknown>[];

    const addPerson = async (shop: string, userId: string, name: string, email: string, role: string) => {
      await q(`insert into "user" (id, name, email) values ($1, $2, $3)`, [userId, name, email]);
      const row = await q(
        `insert into employees (shop_id, user_id, name, email, role) values ($1, $2, $3, $4, $5) returning id`,
        [shop, userId, name, email, role],
      );
      return Number(row[0].id);
    };

    await addPerson("sample-owner", "sample-avery", "Avery", "owner@sample.invalid", "owner");
    const chief = await addPerson("sample-owner", "sample-chief", "Quinn", "quinn@sample.invalid", "chief_estimator");
    await addPerson("sample-owner", "sample-pm", "Harper", "harper@sample.invalid", "Project Manager");
    const est = await addPerson("sample-owner", "sample-est", "Jordan", "jordan@sample.invalid", "estimator");
    await addPerson("sample-owner", "sample-extra", "Extra", "extra@sample.invalid", "apprentice");
    await addPerson("sample-owner", "doug-1", "Doug", "doug@company.com", "owner");
    await q(`insert into "user" (id, name, email) values ('sample-it', 'Sam', 'sam@sample.invalid')`);
    await q(
      `insert into employees (shop_id, user_id, name, email, role) values ('sample-owner', 'sample-it', 'Sam', '', 'it')`,
    );
    await addPerson("sample-lexington", "sample-lex", "Noah", "noah@sample.invalid", "estimator");
    await addPerson("demo-shop-owner", "demo-owner", "Avery Demo", "owner@demo.crok.invalid", "owner");
    const real = await addPerson("harbor-real", "real-est", "Pat", "pat@company.com", "estimator");
    const stray = await addPerson("harbor-real", "stray", "Stray", "stray@sample.invalid", "estimator");

    await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'time', 'none')`, [chief]);
    await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'estimate', 'admin')`, [est]);
    await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'account', 'admin')`, [
      (await q(`select id from employees where user_id = 'doug-1'`))[0].id,
    ]);
    await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'estimate', 'admin')`, [real]);
    await q(`insert into employee_access (employee_id, module_id, access) values ($1, 'job', 'admin')`, [stray]);

    await q(
      `insert into print_logos (user_id, name, is_default) values ('sample-owner', 'Other', false), ('sample-owner', 'Letterhead', true)`,
    );
    await q(`insert into print_logos (user_id, name, is_default) values ('sample-lexington', 'Lex logo', true)`);
    await q(`insert into print_logos (user_id, name, is_default) values ('harbor-real', 'Real logo', true)`);

    for (const [name] of RATE_CASES) {
      await q(`insert into tab_items (user_id, name, unit_cost) values ('sample-owner', $1, 85)`, [name]);
      await q(`insert into tab_items (user_id, name, unit_cost) values ('harbor-real', $1, 85)`, [name]);
    }
    await q(`insert into tab_items (user_id, name, unit_cost) values ('sample-owner', 'Journeyman saved', 140)`);
    await q(`insert into tab_items (user_id, name, unit_cost) values ('sample-lexington', 'Project manager', 85)`);
    await q(`insert into tab_items (user_id, name, unit_cost) values ('sample-lexington', 'Journeyman', 99)`);

    await q(
      `insert into terms_docs (user_id, title, body, is_default) values ('sample-lexington', 'Shop terms', 'Saved by the shop.', true)`,
    );
    await q(
      `insert into terms_docs (user_id, title, body, is_default) values ('harbor-real', 'Real terms', 'Real shop terms.', true)`,
    );

    await q(
      `insert into approval_settings (shop_id, enabled, timesheets, receipts, estimates, estimate_bands, updated_by)
       values ('*', true, false, true, true, $1::jsonb, 'company')`,
      [JSON.stringify(DEFAULT_BANDS)],
    );
    await q(
      `insert into approval_settings (shop_id, enabled, timesheets, receipts, estimates, estimate_bands, updated_by)
       values ('sample-lexington', true, false, false, false, $1::jsonb, 'saved')`,
      [JSON.stringify([{ from: 5000, roles: ["estimator"], people: ["doug-1"] }])],
    );
    await q(
      `insert into approval_settings (shop_id, enabled, timesheets, receipts, estimates, estimate_bands, updated_by)
       values ('harbor-real', false, true, true, false, $1::jsonb, 'real')`,
      [JSON.stringify([{ from: 10, roles: ["owner"], people: ["pat"] }])],
    );

    await q(`insert into company (id, name, shop_id) values (1, '   ', '')`);
    await q(
      `insert into recruit_careers_site (shop_id, company_name) values ('sample-owner', 'Harbor & Pine Electric'), ('sample-lexington', 'Lexington Yard Electric')`,
    );

    await q(
      `insert into print_prefs (user_id, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id)
       values ('sample-lexington', 0.22, 0.4, 0.05, 14, (select id from terms_docs where user_id = 'sample-lexington'), (select id from print_logos where user_id = 'sample-lexington'))`,
    );
    await q(
      `insert into print_prefs (user_id, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id)
       values ('harbor-real', 0.33, 0.2, 0.01, 7, (select id from terms_docs where user_id = 'harbor-real'), (select id from print_logos where user_id = 'harbor-real'))`,
    );
  });

  async function apply() {
    await applySampleEstimateDefaults(q);
  }

  it("fills missing sample defaults, leaves saved values, and ignores other shops and real people", async () => {
    await apply();
    await apply();

    const terms = await q(
      `select id, user_id, title, body, is_default from terms_docs where user_id = 'sample-owner' order by id`,
    );
    assert.equal(terms.length, 1);
    assert.equal(terms[0].title, "Standard Terms (sample)");
    assert.equal(terms[0].is_default, true);
    const body = String(terms[0].body);
    assert.match(body, /Sample text/);
    assert.match(body, /written change order/);
    assert.match(body, /net 30/);
    assert.match(body, /30 days/);
    assert.match(body, /[Pp]ermits and bonds/);
    assert.match(body, /[Cc]oncealed/);
    assert.match(body, /one year/);
    assert.doesNotMatch(body, /\bBOSS\b/);

    const lexTerms = await q(`select title, body from terms_docs where user_id = 'sample-lexington' order by id`);
    assert.deepEqual(lexTerms.map((r) => r.title), ["Shop terms"]);
    assert.equal(lexTerms[0].body, "Saved by the shop.");

    const realTerms = await q(`select count(*)::int as n from terms_docs where user_id = 'harbor-real'`);
    assert.equal(Number(realTerms[0].n), 1);

    const demoTerms = await q(`select title from terms_docs where user_id = 'demo-shop-owner'`);
    assert.equal(demoTerms[0]?.title, "Standard Terms (sample)");

    const ownerPrefs = await q(
      `select overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id
         from print_prefs where user_id = 'sample-owner'`,
    );
    assert.ok(Math.abs(Number(ownerPrefs[0].overhead_pct) - 0.1) < 1e-9);
    assert.ok(Math.abs(Number(ownerPrefs[0].profit_pct) - 0.15) < 1e-9);
    assert.ok(Math.abs(Number(ownerPrefs[0].tax_pct) - 0.0825) < 1e-9);
    assert.equal(Number(ownerPrefs[0].print_valid_days), 30);
    assert.equal(Number(ownerPrefs[0].terms_id), Number(terms[0].id));
    const logo = await q(`select name from print_logos where id = $1`, [ownerPrefs[0].print_logo_id]);
    assert.equal(logo[0].name, "Letterhead");

    const lexPrefs = await q(
      `select overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id
         from print_prefs where user_id = 'sample-lexington'`,
    );
    assert.ok(Math.abs(Number(lexPrefs[0].overhead_pct) - 0.22) < 1e-9);
    assert.ok(Math.abs(Number(lexPrefs[0].profit_pct) - 0.4) < 1e-9);
    assert.ok(Math.abs(Number(lexPrefs[0].tax_pct) - 0.05) < 1e-9);
    assert.equal(Number(lexPrefs[0].print_valid_days), 14);
    const lexTermsId = (await q(`select id from terms_docs where user_id = 'sample-lexington'`))[0].id;
    const lexLogoId = (await q(`select id from print_logos where user_id = 'sample-lexington'`))[0].id;
    assert.equal(Number(lexPrefs[0].terms_id), Number(lexTermsId));
    assert.equal(Number(lexPrefs[0].print_logo_id), Number(lexLogoId));

    const realPrefs = await q(`select overhead_pct, print_valid_days from print_prefs where user_id = 'harbor-real'`);
    assert.ok(Math.abs(Number(realPrefs[0].overhead_pct) - 0.33) < 1e-9);
    assert.equal(Number(realPrefs[0].print_valid_days), 7);

    const rates = await q(`select name, unit_cost from tab_items where user_id = 'sample-owner' order by id`);
    for (const [name, rate] of RATE_CASES) {
      const row = rates.find((r) => r.name === name);
      assert.ok(row, name);
      assert.equal(Number(row.unit_cost), rate ?? 85, name);
    }
    const saved = rates.find((r) => r.name === "Journeyman saved");
    assert.equal(Number(saved?.unit_cost), 140);
    const lexRates = await q(`select name, unit_cost from tab_items where user_id = 'sample-lexington' order by name`);
    assert.equal(Number(lexRates.find((r) => r.name === "Project manager")?.unit_cost), 115);
    assert.equal(Number(lexRates.find((r) => r.name === "Journeyman")?.unit_cost), 99);
    const realRates = await q(`select name, unit_cost from tab_items where user_id = 'harbor-real'`);
    for (const row of realRates) assert.equal(Number(row.unit_cost), 85, String(row.name));

    const company = await q(`select name, shop_id from company where id = 1`);
    assert.equal(company[0].name, "Harbor & Pine Electric");
    assert.equal(company[0].shop_id, "");
    await q(`update company set name = 'Kept Co' where id = 1`);
    await apply();
    const kept = await q(`select name from company where id = 1`);
    assert.equal(kept[0].name, "Kept Co");

    const ownerBands = await q(`select enabled, timesheets, receipts, estimates, estimate_bands from approval_settings where shop_id = 'sample-owner'`);
    assert.equal(ownerBands[0].enabled, true);
    assert.equal(ownerBands[0].timesheets, false);
    assert.equal(ownerBands[0].receipts, true);
    assert.equal(ownerBands[0].estimates, true);
    const parsed = typeof ownerBands[0].estimate_bands === "string" ? JSON.parse(String(ownerBands[0].estimate_bands)) : ownerBands[0].estimate_bands;
    assert.deepEqual(parsed, DEFAULT_BANDS);

    const lexBands = await q(`select timesheets, receipts, estimates, estimate_bands, updated_by from approval_settings where shop_id = 'sample-lexington'`);
    assert.equal(lexBands[0].estimates, false);
    assert.equal(lexBands[0].timesheets, false);
    assert.equal(lexBands[0].receipts, false);
    assert.equal(lexBands[0].updated_by, "saved");
    const lexParsed = typeof lexBands[0].estimate_bands === "string" ? JSON.parse(String(lexBands[0].estimate_bands)) : lexBands[0].estimate_bands;
    assert.equal(lexParsed[0].people[0], "doug-1");
    assert.equal(Number(lexParsed[0].from), 5000);

    const realBands = await q(`select estimates, estimate_bands, updated_by from approval_settings where shop_id = 'harbor-real'`);
    assert.equal(realBands[0].estimates, false);
    assert.equal(realBands[0].updated_by, "real");

    const access = async (userId: string) => {
      const rows = await q(
        `select a.module_id, a.access
           from employee_access a
           join employees e on e.id = a.employee_id
          where e.user_id = $1
          order by a.module_id`,
        [userId],
      );
      return Object.fromEntries(rows.map((r) => [String(r.module_id), String(r.access)]));
    };

    const chiefAccess = await access("sample-chief");
    assert.equal(chiefAccess.time, "none");
    assert.equal(chiefAccess.estimate, "admin");
    assert.equal(chiefAccess.material, "admin");
    assert.equal(chiefAccess.crok, "none");
    assert.equal(Object.keys(chiefAccess).length, 13);

    const pm = await access("sample-pm");
    assert.equal(pm.estimate, "edit");
    assert.equal(pm.job, "admin");
    assert.equal(pm.expense, "edit");
    assert.equal(pm.crok, "none");
    assert.equal(Object.keys(pm).length, 13);

    const estAccess = await access("sample-est");
    assert.equal(estAccess.estimate, "admin");
    assert.equal(estAccess.time, "edit");
    assert.equal(estAccess.manufacture, "edit");

    const ownerAccess = await access("sample-avery");
    assert.equal(ownerAccess.estimate, "admin");
    assert.equal(ownerAccess.me, "admin");
    assert.equal(ownerAccess.apps, "admin");
    assert.equal(ownerAccess.crm, "admin");
    assert.equal(Object.keys(ownerAccess).length, 16);

    const itAccess = await access("sample-it");
    assert.equal(itAccess.estimate, "view");
    assert.equal(itAccess.report, "view");
    assert.equal(itAccess.job, "none");
    assert.equal(Object.keys(itAccess).length, 13);

    assert.deepEqual(await access("sample-extra"), {});
    assert.deepEqual(await access("doug-1"), { account: "admin" });
    assert.deepEqual(await access("demo-owner"), {});
    assert.deepEqual(await access("real-est"), { estimate: "admin" });
    assert.deepEqual(await access("stray"), { job: "admin" });

    const lexEst = await access("sample-lex");
    assert.equal(lexEst.estimate, "edit");

    const counts = await q(`select count(*)::int as n from employee_access`);
    await apply();
    const again = await q(`select count(*)::int as n from employee_access`);
    assert.equal(Number(again[0].n), Number(counts[0].n));
    const termsAgain = await q(`select count(*)::int as n from terms_docs where user_id = 'sample-owner'`);
    assert.equal(Number(termsAgain[0].n), 1);
  });
});

describe("migration 0097 before 0098 and 0100", () => {
  it("leaves old estimates alone and keeps rates when tab codes are made unique", async () => {
    const db = new PGlite();
    await db.exec(`
      create table "user" (
        id text primary key,
        name text not null default '',
        email text not null default ''
      );
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table employee_access (
        employee_id int not null,
        module_id text not null,
        access text not null default 'none',
        primary key (employee_id, module_id)
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null default '',
        name text not null default '',
        terms_id int,
        print_logo_id int,
        created_by text
      );
      create table terms_docs (
        id serial primary key,
        user_id text not null,
        title text not null,
        body text not null default '',
        is_default boolean not null default false,
        updated_at timestamptz not null default now()
      );
      create table tab_items (
        id serial primary key,
        user_id text not null,
        section text not null,
        code text not null default '',
        name text not null,
        unit_cost double precision not null default 85
      );
      create table approval_settings (
        shop_id text primary key,
        enabled boolean not null default true,
        timesheets boolean not null default true,
        receipts boolean not null default true,
        updated_by text not null default '',
        updated_at timestamptz not null default now(),
        estimates boolean not null default true,
        estimate_bands jsonb not null default '[]'::jsonb
      );
    `);
    const q = async (text: string, params: unknown[] = []) =>
      (await db.query(text, params)).rows as Record<string, unknown>[];

    await q(
      `insert into "user" (id, name, email) values ('author-1', 'Ada', 'ada@company.com'), ('sample-avery', 'Avery', 'owner@sample.invalid')`,
    );
    await q(
      `insert into employees (shop_id, user_id, name, email, role) values ('sample-owner', 'sample-avery', 'Avery', 'owner@sample.invalid', 'owner')`,
    );
    await q(
      `insert into terms_docs (user_id, title, body, is_default) values ('author-1', 'Author terms', 'The author saved these.', true)`,
    );
    await q(
      `insert into projects (user_id, number, name, created_by) values ('sample-owner', 'E-1', 'Written by Ada', 'author-1')`,
    );
    await q(`insert into projects (user_id, number, name) values ('sample-owner', 'E-2', 'No author choice')`);
    await q(
      `insert into tab_items (user_id, section, code, name, unit_cost) values
        ('sample-owner', 'Labor', 'LAB-001', 'Journeyman', 85),
        ('sample-owner', 'Labor', 'LAB-001', 'Apprentice', 85),
        ('sample-owner', 'Labor', 'LAB-002', 'Journeyman saved', 140),
        ('harbor-real', 'Labor', 'LAB-001', 'Journeyman', 85),
        ('harbor-real', 'Labor', 'LAB-001', 'Journeyman', 85)`,
    );

    await db.exec(sqlText);
    await q(
      `insert into print_prefs (user_id, terms_id) values ('author-1', (select id from terms_docs where user_id = 'author-1'))`,
    );
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0098_estimate_print_snapshot.sql"), "utf8"));
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0100_tab_item_codes.sql"), "utf8"));
    await db.exec(sqlText);

    const shopTerms = await q(
      `select id, title, is_default from terms_docs where user_id = 'sample-owner' order by id`,
    );
    assert.equal(shopTerms.filter((r) => r.title === "Standard Terms (sample)").length, 1);
    assert.equal(shopTerms.find((r) => r.title === "Standard Terms (sample)")?.is_default, true);

    const prefs = await q(`select terms_id from print_prefs where user_id = 'sample-owner'`);
    assert.equal(
      Number(prefs[0].terms_id),
      Number(shopTerms.find((r) => r.title === "Standard Terms (sample)")?.id),
    );

    const jobs = await q(
      `select p.number, t.title
         from projects p
         left join terms_docs t on t.id = p.terms_id
        where p.user_id = 'sample-owner'
        order by p.number`,
    );
    assert.equal(jobs.find((r) => r.number === "E-1")?.title, "Author terms");
    assert.equal(jobs.find((r) => r.number === "E-2")?.title ?? null, null);
    const authorCopy = shopTerms.find((r) => r.title === "Author terms");
    assert.equal(authorCopy?.is_default, false);

    const rates = await q(
      `select user_id, name, unit_cost, code from tab_items order by user_id, id`,
    );
    const cost = (shop: string, name: string) =>
      Number(rates.find((r) => r.user_id === shop && r.name === name)?.unit_cost);
    assert.equal(cost("sample-owner", "Journeyman"), 80);
    assert.equal(cost("sample-owner", "Apprentice"), 50);
    assert.equal(cost("sample-owner", "Journeyman saved"), 140);
    assert.equal(cost("harbor-real", "Journeyman"), 85);

    const sampleCodes = rates.filter((r) => r.user_id === "sample-owner").map((r) => String(r.code));
    assert.equal(new Set(sampleCodes).size, sampleCodes.length);
    assert.equal(sampleCodes[0], "LAB-001");
    const realCodes = rates.filter((r) => r.user_id === "harbor-real").map((r) => String(r.code));
    assert.equal(new Set(realCodes).size, realCodes.length);

    const index = await q(
      `select indexname from pg_indexes where indexname = 'tab_items_shop_section_code_idx'`,
    );
    assert.equal(index.length, 1);
  });
});
