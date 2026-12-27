import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ESTIMATE_SETUP_READ_ONLY,
  canEditEstimateSetup,
  pickSetupSource,
  copyShopEstimateDefaults,
  logoShownOnEstimate,
  printSettingsNote,
  shownEstimatePrint,
  termsShownOnEstimate,
  type SetupCandidate,
} from "./estimate-setup-core.ts";

const base = {
  isOwner: false,
  isDeveloper: false,
  role: "estimator",
  access: { estimate: "edit" } as Record<string, string> | null,
};

describe("who can edit shop estimating defaults", () => {
  it("owner, developer, owner role, and estimate admin can edit", () => {
    assert.equal(canEditEstimateSetup({ ...base, isOwner: true }), true);
    assert.equal(canEditEstimateSetup({ ...base, isDeveloper: true }), true);
    assert.equal(canEditEstimateSetup({ ...base, role: "owner" }), true);
    assert.equal(canEditEstimateSetup({ ...base, role: "developer" }), true);
    assert.equal(canEditEstimateSetup({ ...base, role: "chief_estimator", access: { estimate: "admin" } }), true);
    assert.equal(canEditEstimateSetup({ ...base, role: "admin", access: { estimate: "admin" } }), true);
  });

  it("estimator, viewer, project manager, admin role at edit, and chief without estimate admin are read-only", () => {
    assert.equal(canEditEstimateSetup(base), false);
    assert.equal(canEditEstimateSetup({ ...base, role: "admin", access: { estimate: "edit" } }), false);
    assert.equal(canEditEstimateSetup({ ...base, role: "viewer", access: { estimate: "view" } }), false);
    assert.equal(canEditEstimateSetup({ ...base, role: "pm", access: { estimate: "edit" } }), false);
    assert.equal(canEditEstimateSetup({ ...base, role: "chief_estimator", access: { estimate: "edit" } }), false);
    assert.equal(canEditEstimateSetup({ ...base, access: null }), false);
  });
});

describe("which person's setup is copied onto the shop", () => {
  const row = (over: Partial<SetupCandidate> & Pick<SetupCandidate, "userId">): SetupCandidate => ({
    owner: false,
    updatedAt: null,
    rowId: 0,
    employeeId: 0,
    ...over,
  });

  it("the owner beats a newer non-owner", () => {
    const picked = pickSetupSource([
      row({ userId: "est", updatedAt: "2026-08-01", rowId: 90, employeeId: 9 }),
      row({ userId: "own", owner: true, updatedAt: "2020-01-01", rowId: 1, employeeId: 1 }),
    ]);
    assert.equal(picked?.userId, "own");
  });

  it("with no owner, the newest time wins and a missing time sorts last", () => {
    const picked = pickSetupSource([
      row({ userId: "old", updatedAt: "2024-01-01", rowId: 50 }),
      row({ userId: "blank", updatedAt: null, rowId: 80 }),
      row({ userId: "new", updatedAt: "2026-01-01", rowId: 2 }),
    ]);
    assert.equal(picked?.userId, "new");
  });

  it("ties fall through to row id, then employee id, then user id", () => {
    assert.equal(
      pickSetupSource([
        row({ userId: "a", updatedAt: "2026-01-01", rowId: 4, employeeId: 9 }),
        row({ userId: "b", updatedAt: "2026-01-01", rowId: 12, employeeId: 1 }),
      ])?.userId,
      "b",
    );
    assert.equal(
      pickSetupSource([
        row({ userId: "a", updatedAt: null, rowId: 3, employeeId: 2 }),
        row({ userId: "b", updatedAt: null, rowId: 3, employeeId: 8 }),
      ])?.userId,
      "b",
    );
    assert.equal(
      pickSetupSource([
        row({ userId: "aaa", rowId: 1, employeeId: 1 }),
        row({ userId: "zzz", rowId: 1, employeeId: 1 }),
      ])?.userId,
      "zzz",
    );
    assert.equal(pickSetupSource([]), null);
  });
});

describe("settings wording", () => {
  it("says saving updates draft money rates, and who can edit", () => {
    const note = "Saving updates the shop defaults. Draft estimates pick up overhead, profit, tax, and MISC. A submitted estimate, an accepted estimate, a job, and letterhead already on an estimate stay as they are.";
    assert.equal(printSettingsNote(null, true), note);
    assert.equal(printSettingsNote({ number: "2026-014", name: "Pump skid" }, true), note);
    assert.equal(printSettingsNote({ number: "2026-014", name: "  " }, true), note);
    assert.equal(printSettingsNote({ number: "2026-014", name: "Pump skid" }, false), ESTIMATE_SETUP_READ_ONLY);
    for (const text of [
      printSettingsNote(null, true),
      printSettingsNote({ number: "2026-014", name: "Pump skid" }, true),
      ESTIMATE_SETUP_READ_ONLY,
    ]) {
      assert.doesNotMatch(text, /BOSS/i);
    }
  });
});

describe("shop settings do not rewrite existing estimates", () => {
  const stored = {
    overheadPct: 0.1,
    profitPct: 0.15,
    taxPct: 0.0825,
    taxExempt: false,
    businessPct: 0,
    businessTabs: [] as string[],
    printShowParts: true,
    printShowNotes: true,
    printShowSigs: true,
    printValidDays: 30,
    termsId: 11,
    printLogoId: 4,
  };
  const shop = copyShopEstimateDefaults({
    ...stored,
    printValidDays: 14,
    termsId: 99,
    printLogoId: 7,
    overheadPct: 0.2,
  });

  it("open and print keep Standard commercial and 30 days after Settings are saved", () => {
    const open = shownEstimatePrint(stored);
    const printed = shownEstimatePrint(stored);
    assert.equal(open.termsId, 11);
    assert.equal(open.printValidDays, 30);
    assert.equal(open.printLogoId, 4);
    assert.equal(printed.termsId, open.termsId);
    assert.equal(printed.printValidDays, open.printValidDays);
    assert.equal(printed.printLogoId, open.printLogoId);
    assert.equal(shop.printValidDays, 14);
    assert.equal(shop.termsId, 99);
    assert.notEqual(open.termsId, shop.termsId);
    assert.notEqual(printed.printValidDays, shop.printValidDays);
  });

  it("a new estimate, and only an explicit apply, copies the shop defaults", () => {
    const fresh = copyShopEstimateDefaults(shop);
    assert.equal(fresh.printValidDays, 14);
    assert.equal(fresh.termsId, 99);
    assert.equal(fresh.printLogoId, 7);
    assert.equal(fresh.overheadPct, 0.2);
    assert.deepEqual(shownEstimatePrint(stored), {
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: 11,
      printLogoId: 4,
    });
  });

  it("opening and printing read the estimate, and Settings save does not write the open one", () => {
    const jobs = readFileSync(join(import.meta.dirname, "jobs.ts"), "utf8");
    const print = readFileSync(join(import.meta.dirname, "../routes/print-options.tsx"), "utf8");
    const proposal = readFileSync(join(import.meta.dirname, "../components/proposal-doc.tsx"), "utf8");
    const sheet = readFileSync(join(import.meta.dirname, "../routes/print.$ref.tsx"), "utf8");
    const page = readFileSync(join(import.meta.dirname, "../routes/jobs.$ref.tsx"), "utf8");
    assert.doesNotMatch(jobs, /applyUserPrintLayout|readPrintPrefsRow/);
    assert.match(jobs, /defaultsForNewEstimate/);
    assert.doesNotMatch(jobs, /applyShopDefaults/);
    assert.doesNotMatch(print, /patchJob/);
    assert.match(proposal, /job\.printValidDays/);
    assert.doesNotMatch(proposal, /getPrintPrefs|readPrintPrefs/);
    assert.match(sheet, /termsShownOnEstimate/);
    assert.match(sheet, /logoShownOnEstimate/);
    assert.doesNotMatch(sheet, /listTerms|isDefault/);
    assert.doesNotMatch(sheet, /getPrintPrefs|readPrintPrefs/);
    assert.doesNotMatch(page, /Apply shop defaults/);
    assert.doesNotMatch(page, /This estimate keeps its own terms/);
    assert.doesNotMatch(page, /BOSS/i);
    assert.match(page, /ClientCombobox/);
  });

  it("calls the markup line Business Multiplier wherever a person reads it", async () => {
    const { BUSINESS_MULTIPLIER_LABEL, BUSINESS_MULTIPLIER_APPLIES, BUSINESS_MULTIPLIER_HINT } =
      await import("./markup-copy.ts");
    assert.equal(BUSINESS_MULTIPLIER_LABEL, "Business Multiplier");
    const print = readFileSync(join(import.meta.dirname, "../routes/print-options.tsx"), "utf8");
    const proposal = readFileSync(join(import.meta.dirname, "../components/proposal-doc.tsx"), "utf8");
    const totals = readFileSync(join(import.meta.dirname, "../components/totals-card.tsx"), "utf8");
    const report = readFileSync(join(import.meta.dirname, "report-spec.ts"), "utf8");
    const help = readFileSync(join(import.meta.dirname, "help/screen-help.ts"), "utf8");
    for (const file of [proposal, totals]) {
      assert.match(file, /BUSINESS_MULTIPLIER_LABEL/);
      assert.doesNotMatch(file, /label="Business"/);
      assert.doesNotMatch(file, /Estimate multiplier/);
    }
    assert.doesNotMatch(print, /label="Business"/);
    assert.doesNotMatch(print, /Estimate multiplier/);
    assert.doesNotMatch(print, /HourTypeSettings|data-help="po-markup"|ProfitBasisFields/);
    assert.match(readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8"), /BUSINESS_MULTIPLIER_APPLIES/);
    assert.match(readFileSync(join(import.meta.dirname, "../components/estimate-markup.tsx"), "utf8"), /BUSINESS_MULTIPLIER_LABEL/);
    assert.equal(BUSINESS_MULTIPLIER_APPLIES, "Business Multiplier applies to");
    assert.match(BUSINESS_MULTIPLIER_HINT, /Business Multiplier starts at 0/);
    assert.match(proposal, /\{BUSINESS_MULTIPLIER_LABEL\}/);
    assert.doesNotMatch(report, /business %/);
    assert.match(report, /Business Multiplier is not included/);
    assert.match(help, /Business Multiplier/);
    assert.doesNotMatch(print, /business_pct/);
  });

  it("an old estimate with no terms of its own does not show the shop terms", () => {
    const shopTerms = { id: 99, title: "Standard Terms (sample)" };
    const legacy = { id: 11, title: "Legacy commercial" };
    assert.equal(termsShownOnEstimate(null, shopTerms), null);
    assert.equal(termsShownOnEstimate(null, legacy), null);
    assert.equal(termsShownOnEstimate(11, legacy)?.title, "Legacy commercial");
    assert.equal(termsShownOnEstimate(11, shopTerms), null);
    const logos = [
      { id: 7, name: "Shop logo" },
      { id: 4, name: "Legacy logo" },
    ];
    assert.equal(logoShownOnEstimate(null, logos), null);
    assert.equal(logoShownOnEstimate(undefined, logos), null);
    assert.equal(logoShownOnEstimate(4, logos)?.name, "Legacy logo");
    assert.equal(logoShownOnEstimate(4, [logos[0]]), null);
  });

  it("snapshots empty terms and logo from the author or owner, never from the shop", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        role text not null default 'estimator'
      );
      create table terms_docs (
        id serial primary key,
        user_id text not null,
        title text not null,
        body text not null default '',
        is_default boolean not null default false,
        updated_at timestamptz not null default now(),
        copied_from int
      );
      create table print_logos (
        id serial primary key,
        user_id text not null,
        name text not null,
        content_type text not null default 'image/png',
        public_path text,
        storage_key text,
        is_default boolean not null default false,
        created_at timestamptz not null default now(),
        data bytea,
        copied_from int
      );
      create table print_prefs (
        user_id text primary key,
        print_valid_days int not null default 30,
        terms_id int,
        print_logo_id int
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        name text not null,
        print_valid_days int not null default 30,
        terms_id int,
        print_logo_id int,
        created_by text
      );
    `);
    const shopTerms = (await db.query<{ id: number }>(
      `insert into terms_docs (user_id, title, is_default) values ('shop', 'Standard Terms (sample)', true) returning id`,
    )).rows[0].id;
    const sampleTerms = (await db.query<{ id: number }>(
      `insert into terms_docs (user_id, title, is_default) values ('sample', 'Standard Terms (sample)', true) returning id`,
    )).rows[0].id;
    const ownTerms = (await db.query<{ id: number }>(
      `insert into terms_docs (user_id, title) values ('shop', 'Standard commercial') returning id`,
    )).rows[0].id;
    const authorTerms = (await db.query<{ id: number }>(
      `insert into terms_docs (user_id, title) values ('author', 'Legacy commercial') returning id`,
    )).rows[0].id;
    const ownerTerms = (await db.query<{ id: number }>(
      `insert into terms_docs (user_id, title) values ('owner-user', 'Owner legacy') returning id`,
    )).rows[0].id;
    const plainTerms = (await db.query<{ id: number }>(
      `insert into terms_docs (user_id, title) values ('plain-author', 'Plain legacy') returning id`,
    )).rows[0].id;
    const shopLogo = (await db.query<{ id: number }>(
      `insert into print_logos (user_id, name, is_default) values ('shop', 'Shop logo', true) returning id`,
    )).rows[0].id;
    const sampleLogo = (await db.query<{ id: number }>(
      `insert into print_logos (user_id, name, is_default) values ('sample', 'Sample logo', true) returning id`,
    )).rows[0].id;
    const ownLogo = (await db.query<{ id: number }>(
      `insert into print_logos (user_id, name) values ('shop', 'Own logo') returning id`,
    )).rows[0].id;
    const authorLogo = (await db.query<{ id: number }>(
      `insert into print_logos (user_id, name) values ('author', 'Author logo') returning id`,
    )).rows[0].id;
    const ownerLogo = (await db.query<{ id: number }>(
      `insert into print_logos (user_id, name) values ('owner-user', 'Owner logo') returning id`,
    )).rows[0].id;
    await db.query(
      `insert into print_prefs (user_id, print_valid_days, terms_id, print_logo_id) values ('shop', 14, $1, $2)`,
      [shopTerms, shopLogo],
    );
    await db.query(
      `insert into print_prefs (user_id, print_valid_days, terms_id, print_logo_id) values ('sample', 14, $1, $2)`,
      [sampleTerms, sampleLogo],
    );
    await db.query(
      `insert into print_prefs (user_id, print_valid_days, terms_id, print_logo_id) values ('author', 45, $1, $2)`,
      [authorTerms, authorLogo],
    );
    await db.query(
      `insert into print_prefs (user_id, print_valid_days, terms_id, print_logo_id) values ('owner-user', 60, $1, $2)`,
      [ownerTerms, ownerLogo],
    );
    await db.query(
      `insert into print_prefs (user_id, print_valid_days, terms_id) values ('plain-author', 21, $1)`,
      [plainTerms],
    );
    await db.exec(`
      insert into employees (shop_id, user_id, name, role) values
        ('shop', 'owner-user', 'Owner', 'Owner'),
        ('shop', 'author', 'Author', 'estimator'),
        ('plain', 'plain-author', 'Plain', 'owner')
    `);
    await db.query(
      `insert into projects (user_id, number, name, print_valid_days, terms_id, print_logo_id, created_by)
       values ('shop', '000177-2026', 'Kept', 30, $1, $2, 'author')`,
      [ownTerms, ownLogo],
    );
    await db.exec(
      `insert into projects (user_id, number, name, print_valid_days, created_by) values ('sample', '000169-2026', 'Won', 30, null)`,
    );
    await db.exec(
      `insert into projects (user_id, number, name, print_valid_days, created_by) values ('shop', '000180-2026', 'Authored', 30, 'author')`,
    );
    await db.exec(
      `insert into projects (user_id, number, name, print_valid_days, created_by) values ('shop', '000181-2026', 'Owned', 30, null)`,
    );
    await db.exec(
      `insert into projects (user_id, number, name, print_valid_days, created_by) values ('shop', '000182-2026', 'Shop writer', 30, 'shop')`,
    );
    await db.exec(
      `insert into projects (user_id, number, name, print_valid_days, created_by) values ('other', '000001-2026', 'Theirs', 30, null)`,
    );
    await db.exec(
      `insert into projects (user_id, number, name, print_valid_days, created_by) values ('plain', '000010-2026', 'No shop settings', 30, 'plain-author')`,
    );
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0098_estimate_print_snapshot.sql"), "utf8");
    assert.doesNotMatch(sql, /prefs\.user_id\s*=\s*p\.user_id/);
    await db.exec(sql);
    await db.exec(sql);
    const rows = (await db.query<{
      number: string;
      print_valid_days: number;
      terms_id: number | null;
      print_logo_id: number | null;
      terms_title: string | null;
      logo_name: string | null;
    }>(
      `select p.number, p.print_valid_days, p.terms_id, p.print_logo_id, t.title as terms_title, l.name as logo_name
       from projects p
       left join terms_docs t on t.id = p.terms_id
       left join print_logos l on l.id = p.print_logo_id
       order by p.number`,
    )).rows;
    const byNumber = Object.fromEntries(rows.map((r) => [r.number, r]));
    assert.equal(byNumber["000177-2026"].print_valid_days, 30);
    assert.equal(byNumber["000177-2026"].terms_id, ownTerms);
    assert.equal(byNumber["000177-2026"].print_logo_id, ownLogo);
    assert.equal(byNumber["000177-2026"].terms_title, "Standard commercial");

    assert.equal(byNumber["000169-2026"].print_valid_days, 30);
    assert.equal(byNumber["000169-2026"].terms_id, null);
    assert.equal(byNumber["000169-2026"].print_logo_id, null);
    assert.equal(byNumber["000169-2026"].terms_title, null);

    assert.equal(byNumber["000180-2026"].terms_title, "Legacy commercial");
    assert.equal(byNumber["000180-2026"].logo_name, "Author logo");
    assert.notEqual(byNumber["000180-2026"].terms_id, shopTerms);
    assert.notEqual(byNumber["000180-2026"].terms_id, authorTerms);
    assert.equal(byNumber["000180-2026"].print_valid_days, 30);

    assert.equal(byNumber["000181-2026"].terms_title, "Owner legacy");
    assert.equal(byNumber["000181-2026"].logo_name, "Owner logo");
    assert.notEqual(byNumber["000181-2026"].terms_id, shopTerms);

    assert.equal(byNumber["000182-2026"].terms_title, "Owner legacy");
    assert.notEqual(byNumber["000182-2026"].terms_id, shopTerms);
    assert.equal(byNumber["000182-2026"].print_valid_days, 30);
    assert.equal(byNumber["000001-2026"].terms_id, null);
    assert.equal(byNumber["000001-2026"].print_logo_id, null);

    assert.equal(byNumber["000010-2026"].terms_title, "Plain legacy");
    assert.equal(byNumber["000010-2026"].print_logo_id, null);
    assert.equal(byNumber["000010-2026"].print_valid_days, 30);

    const shopPref = (await db.query<{ terms_id: number; print_logo_id: number; print_valid_days: number }>(
      `select terms_id, print_logo_id, print_valid_days from print_prefs where user_id = 'shop'`,
    )).rows[0];
    assert.equal(shopPref.terms_id, shopTerms);
    assert.equal(shopPref.print_logo_id, shopLogo);
    assert.equal(shopPref.print_valid_days, 14);
    const copies = (await db.query<{ n: number }>(
      `select count(*)::int as n from terms_docs where user_id = 'shop' and title = 'Standard Terms (sample)'`,
    )).rows[0].n;
    assert.equal(copies, 1);
    const legacyCopies = (await db.query<{ n: number }>(
      `select count(*)::int as n from terms_docs where user_id = 'shop' and copied_from = $1`,
      [authorTerms],
    )).rows[0].n;
    assert.equal(legacyCopies, 1);
  });
});

describe("shop key wiring", () => {
  it("reads and writes print settings, lists, terms, and logos under the shop", () => {
    for (const file of ["print-prefs.ts", "tab-items.ts", "terms.ts", "logos.ts"]) {
      const src = readFileSync(join(import.meta.dirname, file), "utf8");
      assert.match(src, /estimateSetupShop/, `${file} must read the shop`);
      assert.match(src, /assertCanEditEstimateSetup/, `${file} must refuse a read-only save`);
    }
    const letter = readFileSync(join(import.meta.dirname, "../routes/api/letterhead-logo.ts"), "utf8");
    assert.match(letter, /shopIdFor/);
    assert.match(letter, /authorizeRoute/);
    assert.match(letter, /imageResponse/);
  });
});

const SCHEMA = `
  create table employees (
    id serial primary key,
    shop_id text not null,
    user_id text,
    name text not null,
    email text not null default '',
    role text not null default 'estimator',
    active boolean not null default true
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
  create table print_logos (
    id serial primary key,
    user_id text not null,
    name text not null,
    content_type text not null default 'image/jpeg',
    public_path text,
    storage_key text,
    is_default boolean not null default false,
    created_at timestamptz not null default now(),
    data bytea
  );
  create table tab_items (
    id serial primary key,
    user_id text not null,
    section text not null,
    code text not null default '',
    name text not null,
    description text not null default '',
    uom text not null default 'ea',
    unit_cost double precision not null default 85,
    sort_order int not null default 0,
    active boolean not null default true
  );
  create table terms_docs (
    id serial primary key,
    user_id text not null,
    title text not null,
    body text not null default '',
    is_default boolean not null default false,
    updated_at timestamptz not null default now()
  );
  create table projects (
    id serial primary key,
    user_id text not null,
    number text not null,
    name text not null,
    terms_id int,
    print_logo_id int
  );
  create table parts (
    id serial primary key,
    user_id text not null,
    description text not null,
    source_id int,
    is_assembly boolean not null default false
  );
`;

type Pref = { user_id: string; overhead_pct: number; terms_id: number | null; print_logo_id: number | null };
type Term = { id: number; user_id: string; title: string; copied_from: number | null };
type Logo = { id: number; user_id: string; name: string; copied_from: number | null; data: Uint8Array | null };
type Tab = { user_id: string; unit_cost: number };
type Part = { description: string; from_sample: boolean };

describe("migration 0095 copies one setup onto the shop and deletes nothing", () => {
  it("prefers the owner, then the newest rows, remaps the open estimate, and keeps every old row", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(SCHEMA);

    const emp = (shop: string, user: string, role: string) =>
      q(`insert into employees (shop_id, user_id, name, role) values ($1, $2, $2, $3)`, [shop, user, role]);
    const pref = (user: string, overhead: number, at: string | null, terms: number | null = null, logo: number | null = null) =>
      q(
        `insert into print_prefs (user_id, overhead_pct, profit_pct, tax_pct, updated_at, terms_id, print_logo_id)
         values ($1, $2, 0.15, 0.08, $3, $4, $5)`,
        [user, overhead, at, terms, logo],
      );

    await emp("shop-keep", "shop-keep", "owner");
    await emp("shop-keep", "emp-newer", "estimator");
    await q(`alter table print_prefs add column if not exists updated_at timestamptz`);
    await pref("shop-keep", 0.22, "2020-01-01");
    await pref("emp-newer", 0.99, "2026-06-01");

    await emp("shop-owner-role", "person-owner", " Owner ");
    await emp("shop-owner-role", "est-new", "estimator");
    await pref("person-owner", 0.11, "2020-01-01");
    await pref("est-new", 0.55, "2026-01-01");

    await emp("shop-newest", "est-old", "estimator");
    await emp("shop-newest", "est-new2", "estimator");
    await pref("est-old", 0.33, "2024-01-01");
    await pref("est-new2", 0.77, "2026-01-01");

    await emp("shop-null", "est-blank", "estimator");
    await emp("shop-null", "est-dated", "estimator");
    await pref("est-blank", 0.01, null);
    await pref("est-dated", 0.42, "2024-06-01");

    await emp("shop-tie", "emp-low", "estimator");
    await emp("shop-tie", "emp-high", "estimator");
    await pref("emp-low", 0.18, "2025-05-05");
    await pref("emp-high", 0.28, "2025-05-05");

    await emp("shop-tabs", "tabs-owner", "owner");
    await emp("shop-tabs", "pm-tabs", "pm");
    await q(
      `insert into tab_items (user_id, section, name, unit_cost) values ('tabs-owner', 'Labor', 'Journeyman', 95)`,
    );
    await q(
      `insert into tab_items (user_id, section, name, unit_cost) values ('pm-tabs', 'Labor', 'Journeyman', 140)`,
    );

    await emp("shop-tab-id", "tab-first", "estimator");
    await emp("shop-tab-id", "tab-later", "estimator");
    await q(`insert into tab_items (user_id, section, name, unit_cost) values ('tab-first', 'Labor', 'Old', 50)`);
    await q(`insert into tab_items (user_id, section, name, unit_cost) values ('tab-later', 'Labor', 'New', 70)`);

    await emp("shop-keep-tabs", "shop-keep-tabs", "owner");
    await emp("shop-keep-tabs", "pm-keep", "pm");
    await q(`insert into tab_items (user_id, section, name, unit_cost) values ('shop-keep-tabs', 'Labor', 'Shop', 85)`);
    await q(`insert into tab_items (user_id, section, name, unit_cost) values ('pm-keep', 'Labor', 'Mine', 200)`);

    await emp("shop-docs", "writer", "estimator");
    const term = (
      await q<{ id: number }>(
        `insert into terms_docs (user_id, title, body, is_default, updated_at)
         values ('writer', 'Net 30', 'Pay in 30 days', true, '2026-02-02') returning id`,
      )
    )[0];
    const logo = (
      await q<{ id: number }>(
        `insert into print_logos (user_id, name, is_default, created_at, data)
         values ('writer', 'Mark', true, '2026-02-02', $1) returning id`,
        [Buffer.from("logo-bytes")],
      )
    )[0];
    await pref("writer", 0.4, "2026-02-02", term.id, logo.id);
    await q(
      `insert into projects (user_id, number, name, terms_id, print_logo_id) values ('shop-docs', '2026-014', 'Pump skid', $1, $2)`,
      [term.id, logo.id],
    );
    await q(
      `insert into projects (user_id, number, name, terms_id, print_logo_id) values ('writer', 'personal', 'Mine', $1, $2)`,
      [term.id, logo.id],
    );

    await emp("shop-other", "shop-other", "owner");
    await pref("shop-other", 0.3, "2023-03-03");
    await q(`insert into tab_items (user_id, section, name, unit_cost) values ('shop-other', 'Labor', 'Other', 60)`);

    await pref("outsider", 0.66, "2026-09-09");

    await q(`insert into parts (user_id, description, source_id) values ('shop-keep', 'Sample valve', 10)`);
    await q(`insert into parts (user_id, description, source_id) values ('shop-keep', 'Our valve', null)`);
    const partsBefore = (await q<{ n: number }>(`select count(*)::int as n from parts`))[0].n;

    const before = {
      prefs: (await q<{ n: number }>(`select count(*)::int as n from print_prefs`))[0].n,
      tabs: (await q<{ n: number }>(`select count(*)::int as n from tab_items`))[0].n,
      terms: (await q<{ n: number }>(`select count(*)::int as n from terms_docs`))[0].n,
      logos: (await q<{ n: number }>(`select count(*)::int as n from print_logos`))[0].n,
    };

    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0095_shop_estimate_setup.sql"), "utf8");
    await db.exec(sql);

    const overhead = async (user: string) =>
      (await q<Pref>(`select user_id, overhead_pct, terms_id, print_logo_id from print_prefs where user_id = $1`, [user]))[0];

    assert.equal((await overhead("shop-keep")).overhead_pct, 0.22);
    assert.equal((await overhead("emp-newer")).overhead_pct, 0.99);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from print_prefs where user_id = 'shop-keep'`))[0].n, 1);

    assert.equal((await overhead("shop-owner-role")).overhead_pct, 0.11);
    assert.equal((await overhead("person-owner")).overhead_pct, 0.11);
    assert.equal((await overhead("est-new")).overhead_pct, 0.55);

    assert.equal((await overhead("shop-newest")).overhead_pct, 0.77);
    assert.equal((await overhead("shop-null")).overhead_pct, 0.42);
    assert.equal((await overhead("shop-tie")).overhead_pct, 0.28);
    assert.equal((await overhead("outsider")).overhead_pct, 0.66);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from print_prefs where user_id = 'outsider'`))[0].n, 1);
    assert.equal(await overhead("no-such-shop"), undefined);

    const tabs = async (user: string) =>
      q<Tab>(`select user_id, unit_cost from tab_items where user_id = $1 order by unit_cost`, [user]);
    assert.deepEqual((await tabs("shop-tabs")).map((r) => r.unit_cost), [95]);
    assert.deepEqual((await tabs("pm-tabs")).map((r) => r.unit_cost), [140]);
    assert.deepEqual((await tabs("tabs-owner")).map((r) => r.unit_cost), [95]);
    assert.deepEqual((await tabs("shop-tab-id")).map((r) => r.unit_cost), [70]);
    assert.deepEqual((await tabs("tab-first")).map((r) => r.unit_cost), [50]);
    assert.deepEqual((await tabs("shop-keep-tabs")).map((r) => r.unit_cost), [85]);
    assert.deepEqual((await tabs("shop-other")).map((r) => r.unit_cost), [60]);

    const shopTerms = await q<Term>(
      `select id, user_id, title, copied_from from terms_docs where user_id = 'shop-docs'`,
    );
    assert.equal(shopTerms.length, 1);
    assert.equal(shopTerms[0].title, "Net 30");
    assert.equal(shopTerms[0].copied_from, term.id);
    const writerTerms = await q<Term>(`select id, user_id, title, copied_from from terms_docs where user_id = 'writer'`);
    assert.equal(writerTerms.length, 1);
    assert.equal(writerTerms[0].id, term.id);
    assert.equal(writerTerms[0].copied_from, null);

    const shopLogos = await q<Logo>(
      `select id, user_id, name, copied_from, data from print_logos where user_id = 'shop-docs'`,
    );
    assert.equal(shopLogos.length, 1);
    assert.equal(shopLogos[0].copied_from, logo.id);
    assert.equal(Buffer.from(shopLogos[0].data ?? []).toString(), "logo-bytes");
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from print_logos where user_id = 'writer'`))[0].n, 1);

    const shopPref = await overhead("shop-docs");
    assert.equal(shopPref.terms_id, shopTerms[0].id);
    assert.equal(shopPref.print_logo_id, shopLogos[0].id);
    const writerPref = await overhead("writer");
    assert.equal(writerPref.terms_id, term.id);
    assert.equal(writerPref.print_logo_id, logo.id);

    const job = (
      await q<{ terms_id: number; print_logo_id: number }>(
        `select terms_id, print_logo_id from projects where user_id = 'shop-docs'`,
      )
    )[0];
    assert.equal(job.terms_id, shopTerms[0].id);
    assert.equal(job.print_logo_id, shopLogos[0].id);
    const personal = (
      await q<{ terms_id: number; print_logo_id: number }>(
        `select terms_id, print_logo_id from projects where user_id = 'writer'`,
      )
    )[0];
    assert.equal(personal.terms_id, term.id);
    assert.equal(personal.print_logo_id, logo.id);

    assert.equal((await overhead("shop-other")).overhead_pct, 0.3);

    const parts = await q<Part>(`select description, from_sample from parts order by description`);
    assert.equal(parts.length, partsBefore);
    assert.deepEqual(parts, [
      { description: "Our valve", from_sample: false },
      { description: "Sample valve", from_sample: true },
    ]);

    const after = {
      prefs: (await q<{ n: number }>(`select count(*)::int as n from print_prefs`))[0].n,
      tabs: (await q<{ n: number }>(`select count(*)::int as n from tab_items`))[0].n,
      terms: (await q<{ n: number }>(`select count(*)::int as n from terms_docs`))[0].n,
      logos: (await q<{ n: number }>(`select count(*)::int as n from print_logos`))[0].n,
    };
    assert.ok(after.prefs > before.prefs);
    assert.ok(after.tabs > before.tabs);
    assert.equal(after.terms, before.terms + 1);
    assert.equal(after.logos, before.logos + 1);

    await db.exec(sql);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from print_prefs`))[0].n, after.prefs);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from tab_items`))[0].n, after.tabs);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from terms_docs`))[0].n, after.terms);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from print_logos`))[0].n, after.logos);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from parts`))[0].n, partsBefore);
  });

  it("runs when letterhead tables were never created, and skips the sample flag without source_id", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        role text not null default 'estimator'
      );
      create table tab_items (
        id serial primary key,
        user_id text not null,
        section text not null,
        code text not null default '',
        name text not null,
        description text not null default '',
        uom text not null default 'ea',
        unit_cost double precision not null default 85,
        sort_order int not null default 0,
        active boolean not null default true
      );
      create table terms_docs (
        id serial primary key,
        user_id text not null,
        title text not null,
        body text not null default '',
        is_default boolean not null default false,
        updated_at timestamptz not null default now()
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        name text not null,
        terms_id int
      );
      create table parts (
        id serial primary key,
        user_id text not null,
        description text not null
      );
    `);
    await db.exec(`insert into employees (shop_id, user_id, name, role) values ('bare', 'bare', 'Owner', 'owner')`);
    await db.exec(`insert into employees (shop_id, user_id, name, role) values ('bare', 'est', 'Est', 'estimator')`);
    await db.exec(`insert into tab_items (user_id, section, name, unit_cost) values ('est', 'Labor', 'Journeyman', 90)`);
    await db.exec(`insert into terms_docs (user_id, title, body) values ('est', 'Net 15', 'Pay soon')`);
    await db.exec(`insert into projects (user_id, number, name, terms_id) values ('bare', '2026-001', 'Job', 1)`);
    await db.exec(`insert into parts (user_id, description) values ('bare', 'Real part')`);
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0095_shop_estimate_setup.sql"), "utf8");
    await db.exec(sql);
    const parts = (await db.query<{ description: string; from_sample: boolean }>(`select description, from_sample from parts`)).rows;
    assert.deepEqual(parts, [{ description: "Real part", from_sample: false }]);
    const state = (await db.query<{ n: number }>(`select count(*)::int as n from catalog_sample_state`)).rows;
    assert.equal(state[0].n, 0);
    const tabs = (await db.query<{ n: number }>(`select count(*)::int as n from tab_items where user_id = 'bare'`)).rows;
    assert.equal(tabs[0].n, 1);
    const terms = (await db.query<{ n: number }>(`select count(*)::int as n from terms_docs where user_id = 'est'`)).rows;
    assert.equal(terms[0].n, 1);
    assert.equal((await db.query<{ n: number }>(`select count(*)::int as n from tab_items where user_id = 'est'`)).rows[0].n, 1);
  });
});

describe("migration 0102 fills blank terms and logos from shop settings", () => {
  const sql = readFileSync(join(import.meta.dirname, "../../migrations/0102_estimate_shop_terms_logo.sql"), "utf8");

  const termsPreview = `
    select p.user_id as shop_id, count(*)::int as jobs
    from projects p
    join lateral (
      select coalesce(
        (
          select t.id
          from print_prefs s
          join terms_docs t on t.id = s.terms_id and t.user_id = p.user_id
          where s.user_id = p.user_id
            and s.terms_id is not null
            and s.terms_id <> 0
          limit 1
        ),
        (
          select t.id
          from terms_docs t
          where t.user_id = p.user_id
          order by t.is_default desc, t.title, t.id
          limit 1
        )
      ) as terms_id
    ) chosen on chosen.terms_id is not null
    where (p.terms_id is null or p.terms_id = 0)
    group by p.user_id
    order by p.user_id`;
  const logoPreview = `
    select p.user_id as shop_id, count(*)::int as jobs
    from projects p
    join lateral (
      select coalesce(
        (
          select l.id
          from print_prefs s
          join print_logos l on l.id = s.print_logo_id and l.user_id = p.user_id
          where s.user_id = p.user_id
            and s.print_logo_id is not null
            and s.print_logo_id <> 0
          limit 1
        ),
        (
          select l.id
          from print_logos l
          where l.user_id = p.user_id
          order by l.is_default desc, l.id
          limit 1
        )
      ) as print_logo_id
    ) chosen on chosen.print_logo_id is not null
    where (p.print_logo_id is null or p.print_logo_id = 0)
    group by p.user_id
    order by p.user_id`;

  it("is a no-op when projects or shop settings were never created", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const empty = new PGlite();
    await empty.exec(sql);
    await empty.exec(sql);
    const bare = new PGlite();
    await bare.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        status text not null default 'estimate',
        overhead_pct double precision not null default 0.10,
        terms_id int,
        print_logo_id int
      );
    `);
    await bare.exec(`insert into projects (user_id, number) values ('shop', 'E-1')`);
    await bare.exec(sql);
    const still = (
      await bare.query<{ terms_id: number | null; print_logo_id: number | null }>(
        `select terms_id, print_logo_id from projects`,
      )
    ).rows[0];
    assert.equal(still.terms_id, null);
    assert.equal(still.print_logo_id, null);
  });

  it("fills blanks on estimates and won jobs, and leaves stored choices and shops with no defaults", async () => {
    assert.match(sql, /0102/);
    assert.doesNotMatch(sql, /0101_deploys/);
    assert.doesNotMatch(sql, /\bBOSS\b/);
    assert.doesNotMatch(sql, /p\.status/);
    assert.doesNotMatch(sql, /overhead_pct|profit_pct|tax_pct|print_valid_days/);
    assert.ok(sql.includes("select p.user_id as shop_id, count(*)::int as jobs"));
    assert.ok(sql.includes("order by t.is_default desc, t.title, t.id"));
    assert.ok(sql.includes("order by l.is_default desc, l.id"));
    assert.doesNotMatch(sql, /update\s+print_prefs/i);

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table terms_docs (
        id serial primary key,
        user_id text not null,
        title text not null,
        body text not null default '',
        is_default boolean not null default false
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
        print_valid_days int not null default 30,
        terms_id int,
        print_logo_id int
      );
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        status text not null default 'estimate',
        overhead_pct double precision not null default 0.10,
        profit_pct double precision not null default 0.15,
        tax_pct double precision not null default 0.0825,
        print_valid_days int not null default 30,
        terms_id int,
        print_logo_id int
      );
    `);
    const shopTerms = (
      await db.query<{ id: number }>(
        `insert into terms_docs (user_id, title, is_default) values ('shop', 'Shop terms', true) returning id`,
      )
    ).rows[0].id;
    const shopLogo = (
      await db.query<{ id: number }>(
        `insert into print_logos (user_id, name, is_default) values ('shop', 'Shop logo', true) returning id`,
      )
    ).rows[0].id;
    const otherTerms = (
      await db.query<{ id: number }>(
        `insert into terms_docs (user_id, title) values ('other', 'Other terms') returning id`,
      )
    ).rows[0].id;
    const otherLogo = (
      await db.query<{ id: number }>(
        `insert into print_logos (user_id, name) values ('other', 'Other logo') returning id`,
      )
    ).rows[0].id;
    const keptTerms = (
      await db.query<{ id: number }>(
        `insert into terms_docs (user_id, title) values ('shop', 'Job terms') returning id`,
      )
    ).rows[0].id;
    const keptLogo = (
      await db.query<{ id: number }>(
        `insert into print_logos (user_id, name) values ('shop', 'Job logo') returning id`,
      )
    ).rows[0].id;
    await db.query(
      `insert into print_prefs (user_id, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id)
       values ('shop', 0.33, 0.2, 0.08, 14, $1, $2)`,
      [shopTerms, shopLogo],
    );
    await db.query(
      `insert into print_prefs (user_id, terms_id, print_logo_id) values ('foreign', $1, $2)`,
      [otherTerms, otherLogo],
    );
    await db.exec(
      `insert into print_prefs (user_id, overhead_pct, print_valid_days) values ('empty-shop', 0.4, 21)`,
    );
    const olderTerms = (
      await db.query<{ id: number }>(
        `insert into terms_docs (user_id, title, is_default) values ('defaults-shop', 'AAA not default', false) returning id`,
      )
    ).rows[0].id;
    const defaultTerms = (
      await db.query<{ id: number }>(
        `insert into terms_docs (user_id, title, is_default) values ('defaults-shop', 'Standard commercial', true) returning id`,
      )
    ).rows[0].id;
    const defaultShopLogo = (
      await db.query<{ id: number }>(
        `insert into print_logos (user_id, name, is_default) values ('defaults-shop', 'Owner logo', true) returning id`,
      )
    ).rows[0].id;
    await db.query(
      `insert into print_prefs (user_id, print_logo_id) values ('defaults-shop', $1)`,
      [defaultShopLogo],
    );
    const lowLogo = (
      await db.query<{ id: number }>(
        `insert into print_logos (user_id, name, is_default) values ('logo-shop', 'Older logo', false) returning id`,
      )
    ).rows[0].id;
    const defaultLogo = (
      await db.query<{ id: number }>(
        `insert into print_logos (user_id, name, is_default) values ('logo-shop', 'Default logo', true) returning id`,
      )
    ).rows[0].id;
    const logoShopTerms = (
      await db.query<{ id: number }>(
        `insert into terms_docs (user_id, title, is_default) values ('logo-shop', 'Pinned terms', false) returning id`,
      )
    ).rows[0].id;
    await db.query(`insert into print_prefs (user_id, terms_id) values ('logo-shop', $1)`, [logoShopTerms]);
    const lexTerms = (
      await db.query<{ id: number }>(
        `insert into terms_docs (user_id, title, is_default) values ('no-logo-shop', 'Lex terms', true) returning id`,
      )
    ).rows[0].id;
    await db.query(`insert into print_prefs (user_id, terms_id) values ('no-logo-shop', $1)`, [lexTerms]);
    await db.query(
      `insert into projects (user_id, number, status, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id)
       values
         ('shop', 'blank-est', 'estimate', 0.11, 0.22, 0.07, 45, null, null),
         ('shop', 'kept-est', 'estimate', 0.11, 0.22, 0.07, 45, $1, $2),
         ('shop', 'blank-won', 'won', 0.11, 0.22, 0.07, 45, null, null),
         ('shop', 'kept-won', 'won', 0.11, 0.22, 0.07, 45, $1, $2),
         ('shop', 'zero', 'active', 0.11, 0.22, 0.07, 45, 0, 0),
         ('shop', 'terms-only', 'closed', 0.11, 0.22, 0.07, 45, $1, null),
         ('empty-shop', 'no-defaults', 'estimate', 0.19, 0.12, 0.05, 60, null, null),
         ('empty-shop', 'no-defaults-won', 'won', 0.19, 0.12, 0.05, 60, null, null),
         ('lonely', 'no-settings', 'estimate', 0.1, 0.15, 0.08, 30, null, null),
         ('foreign', 'not-ours', 'won', 0.1, 0.15, 0.08, 30, null, null),
         ('defaults-shop', 'def-est', 'estimate', 0.11, 0.22, 0.07, 45, null, null),
         ('defaults-shop', 'def-won', 'won', 0.11, 0.22, 0.07, 45, null, null),
         ('logo-shop', 'logo-est', 'estimate', 0.11, 0.22, 0.07, 45, null, null),
         ('no-logo-shop', 'lex', 'active', 0.11, 0.22, 0.07, 45, null, null)`,
      [keptTerms, keptLogo],
    );
    assert.ok(olderTerms < defaultTerms);
    assert.ok(lowLogo < defaultLogo);

    const beforeTerms = (await db.query<{ shop_id: string; jobs: number }>(termsPreview)).rows;
    const beforeLogos = (await db.query<{ shop_id: string; jobs: number }>(logoPreview)).rows;
    assert.deepEqual(beforeTerms, [
      { shop_id: "defaults-shop", jobs: 2 },
      { shop_id: "logo-shop", jobs: 1 },
      { shop_id: "no-logo-shop", jobs: 1 },
      { shop_id: "shop", jobs: 3 },
    ]);
    assert.deepEqual(beforeLogos, [
      { shop_id: "defaults-shop", jobs: 2 },
      { shop_id: "logo-shop", jobs: 1 },
      { shop_id: "shop", jobs: 4 },
    ]);

    await db.exec(sql);

    type Row = {
      number: string;
      status: string;
      overhead_pct: number;
      profit_pct: number;
      tax_pct: number;
      print_valid_days: number;
      terms_id: number | null;
      print_logo_id: number | null;
    };
    const rows = (
      await db.query<Row>(
        `select number, status, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id
         from projects order by number`,
      )
    ).rows;
    const byNumber = Object.fromEntries(rows.map((r) => [r.number, r]));

    assert.equal(byNumber["blank-est"].terms_id, shopTerms);
    assert.equal(byNumber["blank-est"].print_logo_id, shopLogo);
    assert.equal(Number(byNumber["blank-est"].overhead_pct), 0.11);
    assert.equal(Number(byNumber["blank-est"].profit_pct), 0.22);
    assert.equal(Number(byNumber["blank-est"].tax_pct), 0.07);
    assert.equal(Number(byNumber["blank-est"].print_valid_days), 45);

    assert.equal(byNumber["kept-est"].terms_id, keptTerms);
    assert.equal(byNumber["kept-est"].print_logo_id, keptLogo);

    assert.equal(byNumber["blank-won"].terms_id, shopTerms);
    assert.equal(byNumber["blank-won"].print_logo_id, shopLogo);
    assert.equal(byNumber["blank-won"].status, "won");
    assert.equal(Number(byNumber["blank-won"].overhead_pct), 0.11);
    assert.equal(Number(byNumber["blank-won"].print_valid_days), 45);

    assert.equal(byNumber["kept-won"].terms_id, keptTerms);
    assert.equal(byNumber["kept-won"].print_logo_id, keptLogo);
    assert.equal(byNumber["kept-won"].status, "won");

    assert.equal(byNumber["zero"].terms_id, shopTerms);
    assert.equal(byNumber["zero"].print_logo_id, shopLogo);
    assert.equal(byNumber["terms-only"].terms_id, keptTerms);
    assert.equal(byNumber["terms-only"].print_logo_id, shopLogo);

    assert.equal(byNumber["no-defaults"].terms_id, null);
    assert.equal(byNumber["no-defaults"].print_logo_id, null);
    assert.equal(byNumber["no-defaults-won"].terms_id, null);
    assert.equal(byNumber["no-defaults-won"].print_logo_id, null);
    assert.equal(Number(byNumber["no-defaults"].overhead_pct), 0.19);
    assert.equal(Number(byNumber["no-defaults"].print_valid_days), 60);
    assert.equal(byNumber["no-settings"].terms_id, null);
    assert.equal(byNumber["no-settings"].print_logo_id, null);
    assert.equal(byNumber["not-ours"].terms_id, null);
    assert.equal(byNumber["not-ours"].print_logo_id, null);

    assert.equal(byNumber["def-est"].terms_id, defaultTerms);
    assert.equal(byNumber["def-est"].print_logo_id, defaultShopLogo);
    assert.notEqual(byNumber["def-est"].terms_id, olderTerms);
    assert.equal(byNumber["def-won"].terms_id, defaultTerms);
    assert.equal(byNumber["def-won"].print_logo_id, defaultShopLogo);
    assert.equal(byNumber["def-won"].status, "won");
    assert.equal(byNumber["logo-est"].terms_id, logoShopTerms);
    assert.equal(byNumber["logo-est"].print_logo_id, defaultLogo);
    assert.notEqual(byNumber["logo-est"].print_logo_id, lowLogo);
    assert.equal(byNumber["lex"].terms_id, lexTerms);
    assert.equal(byNumber["lex"].print_logo_id, null);

    const fallbackPrefs = (
      await db.query<{ terms_id: number | null; print_logo_id: number | null }>(
        `select terms_id, print_logo_id from print_prefs where user_id = 'defaults-shop'`,
      )
    ).rows[0];
    assert.equal(fallbackPrefs.terms_id, null);
    assert.equal(fallbackPrefs.print_logo_id, defaultShopLogo);
    const logoPrefs = (
      await db.query<{ terms_id: number | null; print_logo_id: number | null }>(
        `select terms_id, print_logo_id from print_prefs where user_id = 'logo-shop'`,
      )
    ).rows[0];
    assert.equal(logoPrefs.terms_id, logoShopTerms);
    assert.equal(logoPrefs.print_logo_id, null);

    const prefs = (
      await db.query<{ overhead_pct: number; print_valid_days: number; terms_id: number; print_logo_id: number }>(
        `select overhead_pct, print_valid_days, terms_id, print_logo_id from print_prefs where user_id = 'shop'`,
      )
    ).rows[0];
    assert.equal(Number(prefs.overhead_pct), 0.33);
    assert.equal(Number(prefs.print_valid_days), 14);
    assert.equal(prefs.terms_id, shopTerms);
    assert.equal(prefs.print_logo_id, shopLogo);

    const after = rows.map((r) => ({ ...r }));
    await db.exec(sql);
    const again = (
      await db.query<Row>(
        `select number, status, overhead_pct, profit_pct, tax_pct, print_valid_days, terms_id, print_logo_id
         from projects order by number`,
      )
    ).rows;
    assert.deepEqual(again, after);
    assert.deepEqual((await db.query(termsPreview)).rows, []);
    assert.deepEqual((await db.query(logoPreview)).rows, []);
  });
});
