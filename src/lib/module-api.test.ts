import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { STEP_UP_GRANT } from "./auth/mfa-methods-core.ts";
import { computeTotals } from "./totals.ts";
import { headerModules } from "./nav-rail.ts";
import {
  ESTIMATE_WEBHOOK_EVENTS,
  createApiKey,
  hashApiKey,
  setModuleEnabled,
  type ApiActor,
} from "./module-api-core.ts";
import { authorizeModuleApi, dispatchEstimating } from "./module-api-estimating.ts";

const LOCAL = { CROK_AUTH_MODE: "local" };
const root = new URL("../../", import.meta.url);

function read(rel: string): string {
  return readFileSync(new URL(rel, root), "utf8");
}

type Pg = {
  exec: (sql: string) => Promise<unknown>;
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  close?: () => Promise<void>;
};

async function openDb(): Promise<{ db: Pg; q: <T>(text: string, params?: unknown[]) => Promise<T[]> }> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite() as unknown as Pg;
  await db.exec(`
    create table company (id int primary key, name text not null default '', shop_id text);
    create table employees (id serial primary key, user_id text, shop_id text);
    create table shop_roles (id serial primary key, shop_id text, slug text);
    create table field_jobs (id serial primary key, shop_id text, source_project_id int);
    create table estimate_number_formats (shop_id text, kind text);
    create table assembly_tab_labels (shop_id text, tab_key text, label text);
    create table projects (
      id serial primary key,
      user_id text,
      number text not null default '',
      name text not null default '',
      client text not null default '',
      description text not null default '',
      status text not null default 'estimate',
      bid_state text,
      overhead_pct double precision not null default 0,
      profit_pct double precision not null default 0,
      tax_pct double precision not null default 0,
      tax_exempt boolean not null default false,
      business_pct double precision,
      business_tabs text,
      overhead_mode text,
      overhead_amount double precision,
      profit_mode text,
      profit_amount double precision,
      business_mode text,
      business_amount double precision,
      business_from_sections boolean,
      tax_scope text,
      tax_material boolean,
      tax_labor boolean,
      labor_basis text,
      labor_profit_pct double precision,
      material_profit_pct double precision,
      misc_pct double precision,
      inhouse_method text,
      inhouse_pct double precision,
      field_method text,
      field_pct double precision,
      created_at timestamptz not null default now(),
      crm_account_id text
    );
    create table parts (
      id serial primary key,
      user_id text,
      part_number text not null default '',
      is_assembly boolean not null default false
    );
    create table terms_docs (id serial primary key, user_id text);
    create table score_cards (id serial primary key, user_id text);
    create table tab_items (id serial primary key, user_id text);
    create table print_logos (id serial primary key, user_id text);
    create table industry_types (id serial primary key, user_id text);
    create table part_types (id serial primary key, user_id text);
    create table bid_uploads (id text primary key, user_id text);
    create table line_items (
      id serial primary key,
      user_id text,
      project_id int,
      section text not null default 'Material',
      part_number text not null default '',
      description text not null default '',
      qty double precision not null default 1,
      unit text not null default 'ea',
      unit_cost double precision not null default 0,
      sort_order int not null default 0,
      misc_applies boolean,
      misc_base double precision,
      misc_resolved boolean,
      eng_hours double precision,
      eng_ot_hours double precision,
      shop_hours double precision,
      su_db_hours double precision,
      su_db_ot_hours double precision,
      sb_hours double precision,
      sb_ot_hours double precision,
      shop_wire_hours double precision,
      estimate_section_id int
    );
    create table change_orders (
      id serial primary key,
      user_id text,
      project_id int,
      number text not null default '',
      title text not null default '',
      amount double precision not null default 0,
      status text not null default 'open',
      notes text not null default '',
      created_at timestamptz not null default now()
    );
    create table estimate_sections (
      id serial primary key,
      user_id text,
      project_id int,
      name text not null default '',
      sort_order int not null default 0,
      description text,
      business_pct double precision,
      business_material boolean,
      business_labor boolean,
      business_rest boolean,
      is_default boolean,
      locked boolean
    );
    create table estimate_revisions (
      id serial primary key,
      user_id text,
      project_id int,
      rev int not null,
      status text not null default '',
      notes text,
      baseline double precision,
      published_at timestamptz
    );
    create table shop_mfa_step (
      id text primary key,
      user_id text not null,
      action text not null,
      scope text not null default '',
      method text not null,
      expires_at timestamptz not null,
      used_at timestamptz
    );
    create table shop_mfa_hold (
      user_id text not null,
      action text not null,
      scope text not null default '',
      expires_at timestamptz not null,
      primary key (user_id, action, scope)
    );
  `);
  const q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return { db, q };
}

async function grant(q: <T>(text: string, params?: unknown[]) => Promise<T[]>, id: string, userId: string, action: string, scope: string) {
  await q(
    `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
     values ($1, $2, $3, $4, 'passkey', now() + interval '10 minutes')`,
    [id, userId, action, scope],
  );
}

function request(method: string, path: string, key?: string): Request {
  const headers = new Headers();
  if (key) headers.set("authorization", `Bearer ${key}`);
  return new Request(`https://shop.example${path}`, { method, headers });
}

describe("estimate company backfill", () => {
  it("fills only a clean company and lists every other id", async () => {
    const { db, q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'A', 'shop-a'), (2, 'B', 'shop-b')`);
    await q(
      `insert into employees (user_id, shop_id) values ('pat', 'shop-a'), ('sam', 'shop-a'), ('sam', 'shop-b')`,
    );
    const clean = (await q<{ id: number }>(
      `insert into projects (user_id, number, name) values ('shop-a', 'E-1', 'Clean') returning id`,
    ))[0]!.id;
    const seat = (await q<{ id: number }>(
      `insert into projects (user_id, number, name) values ('pat', 'E-2', 'One seat') returning id`,
    ))[0]!.id;
    const both = (await q<{ id: number }>(
      `insert into projects (user_id, number, name) values ('sam', 'E-3', 'Two shops') returning id`,
    ))[0]!.id;
    const blank = (await q<{ id: number }>(
      `insert into projects (user_id, number, name) values ('', 'E-4', 'Blank') returning id`,
    ))[0]!.id;
    const loner = (await q<{ id: number }>(
      `insert into projects (user_id, number, name) values ('loner', 'E-5', 'No seat') returning id`,
    ))[0]!.id;
    const clashA = (await q<{ id: number }>(
      `insert into projects (user_id, number, name) values ('shop-a', 'E-9', 'Clash shop') returning id`,
    ))[0]!.id;
    const clashB = (await q<{ id: number }>(
      `insert into projects (user_id, number, name) values ('pat', 'E-9', 'Clash seat') returning id`,
    ))[0]!.id;
    await q(`insert into field_jobs (shop_id, source_project_id) values ('shop-a', $1)`, [both]);
    await q(`insert into parts (user_id, part_number) values ('loner', 'P-1')`);
    await db.exec(read("migrations/0265_estimate_company.sql"));

    const filled = await q<{ id: number; shop_id: string | null }>(
      `select id, shop_id from projects order by id`,
    );
    const byId = new Map(filled.map((row) => [Number(row.id), row.shop_id]));
    assert.equal(byId.get(clean), "shop-a");
    assert.equal(byId.get(seat), "shop-a");
    assert.equal(byId.get(both), null);
    assert.equal(byId.get(blank), null);
    assert.equal(byId.get(loner), null, "a person id with no seat is not treated as a shop");
    assert.equal(byId.get(clashA), null);
    assert.equal(byId.get(clashB), null);

    await q(`select set_config('crok.install_scope', 'on', false)`);
    const report = await q<{ table_name: string; row_id: string; class: string }>(
      `select table_name, row_id, class from estimate_shop_backfill_report order by table_name, row_id`,
    );
    const projects = report.filter((row) => row.table_name === "projects");
    assert.equal(projects.length, 5);
    const projectClass = new Map(projects.map((row) => [row.row_id, row.class]));
    assert.equal(projectClass.get(String(both)), "ambiguous_seat");
    assert.equal(projectClass.get(String(blank)), "blank_user");
    assert.equal(projectClass.get(String(loner)), "unassigned");
    assert.equal(projectClass.get(String(clashA)), "number_collision");
    assert.equal(projectClass.get(String(clashB)), "number_collision");
    assert.equal(report.filter((row) => row.table_name === "parts").length, 1);
    const counted = await q<{ n: number }>(`select count(*)::int as n from estimate_shop_backfill_report`);
    assert.equal(counted[0]!.n, report.length);

    await db.exec(read("migrations/0265_estimate_company.sql"));
    const again = await q<{ shop_id: string | null }>(`select shop_id from projects where id = $1`, [loner]);
    assert.equal(again[0]!.shop_id, null);

    await db.exec(read("migrations/down/0265_estimate_company.sql"));
    const kept = await q<{ n: number }>(`select count(*)::int as n from projects`);
    assert.equal(kept[0]!.n, 7);
    const cols = await q<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
        where table_name = 'projects' and column_name = 'shop_id'`,
    );
    assert.equal(cols[0]!.n, 0);
    await db.close?.();
  });
});

describe("module API", () => {
  it("hides a turned-off module and keeps Me, CROKPIT, and Sandbox on the menu", () => {
    const owner = { isOwner: true, isDeveloper: false, access: {}, role: "owner" };
    assert.equal(headerModules(owner).some((mod) => mod.id === "estimate"), true);
    const hidden = headerModules({ ...owner, disabledModules: new Set(["estimate"]) });
    assert.equal(hidden.some((mod) => mod.id === "estimate"), false);
    const locked = headerModules({ ...owner, disabledModules: new Set(["storage", "me", "crok"]) });
    assert.equal(locked.some((mod) => mod.id === "storage"), true);
    assert.equal(locked.some((mod) => mod.id === "me"), true);
    assert.equal(locked.some((mod) => mod.id === "crok"), true);
  });

  it("keeps the Dec 4 webhook event names", () => {
    const doc = read("docs/module-api.md");
    for (const name of ESTIMATE_WEBHOOK_EVENTS) {
      assert.ok(doc.includes(name), name);
    }
    const route = read("src/routes/api/v1/estimating/$.ts");
    assert.match(route, /authorizeModuleApi\(/);
    assert.doesNotMatch(route, /authorizeRoute\(/);
    assert.doesNotMatch(route, /sessionUserId/);
  });

  it("isolates companies, gates auth and MFA, and matches screen totals", async () => {
    const { db, q } = await openDb();
    await q(`insert into company (id, name, shop_id) values (1, 'A', 'shop-a'), (2, 'B', 'shop-b')`);
    await db.exec(read("migrations/0265_estimate_company.sql"));
    await db.exec(read("migrations/0266_api_core.sql"));

    const ours = (await q<{ id: number }>(
      `insert into projects (
         user_id, number, name, client, description, status, bid_state,
         overhead_pct, profit_pct, tax_pct, tax_exempt, business_pct, misc_pct, crm_account_id
       ) values (
         'shop-a', 'E-1', 'Panel', 'Pine Electric', 'A bid', 'estimate', 'draft',
         0.1, 0.2, 0.0825, false, 0, 0, '11111111-1111-1111-1111-111111111111'
       ) returning id`,
    ))[0]!.id;
    const theirs = (await q<{ id: number }>(
      `insert into projects (user_id, number, name, client, status) values ('shop-b', 'E-1', 'Other', 'Other Co', 'estimate') returning id`,
    ))[0]!.id;
    await db.exec(read("migrations/0265_estimate_company.sql"));
    await q(
      `insert into line_items (user_id, project_id, section, description, qty, unit_cost, misc_applies)
       values ('shop-a', $1, 'Material', 'Wire', 2, 50, false)`,
      [ours],
    );
    await q(
      `insert into line_items (user_id, project_id, section, description, qty, unit_cost)
       values ('stranger', $1, 'Material', 'Hidden', 9, 9)`,
      [ours],
    );
    await q(
      `insert into change_orders (user_id, project_id, number, title, amount, status)
       values ('shop-a', $1, 'CO-1', 'Add', 10, 'open'), ('shop-a', $1, 'CO-2', 'Void', 99, 'void')`,
      [ours],
    );
    await q(
      `insert into estimate_revisions (user_id, project_id, rev, status, notes)
       values ('shop-a', $1, 1, 'published', 'First')`,
      [ours],
    );

    await q(`select set_config('crok.shop_id', 'shop-a', false)`);
    const estimator: ApiActor = { userId: "est", shopId: "shop-a", role: "estimator", isOwner: false };
    await assert.rejects(createApiKey(q, estimator, "", LOCAL), /owner or an admin/);
    await grant(q, "est-grant", "est", "api.key", "shop-a");
    await assert.rejects(createApiKey(q, estimator, "est-grant", LOCAL), /owner or an admin/);
    const unused = await q<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'est-grant'`);
    assert.equal(unused[0]!.used_at, null);

    const admin: ApiActor = { userId: "ada", shopId: "shop-a", role: "admin", isOwner: false };
    await assert.rejects(createApiKey(q, admin, "", LOCAL), new Error(STEP_UP_GRANT));
    await grant(q, "key-grant", "ada", "api.key", "shop-a");
    const made = await createApiKey(q, admin, "key-grant", LOCAL);
    assert.match(made.key, /^crok_/);
    const stored = await q<{ key_hash: string; can_write: boolean }>(`select key_hash, can_write from api_key where id = $1`, [made.id]);
    assert.equal(stored[0]!.key_hash, hashApiKey(made.key));
    assert.equal(stored[0]!.can_write, false);
    assert.equal(JSON.stringify(stored).includes(made.key), false);
    await assert.rejects(createApiKey(q, admin, "key-grant", LOCAL), /Nothing was changed/);

    await grant(q, "mod-grant", "ada", "module.switch", "shop-a:estimate");
    await setModuleEnabled(q, admin, "estimate", false, "mod-grant", LOCAL);
    const off = await authorizeModuleApi(q, request("GET", "/api/v1/estimating/estimates", made.key));
    assert.equal(off.ok, true);
    if (!off.ok) return;
    const hidden = await dispatchEstimating(q, off.credential, request("GET", "/api/v1/estimating/estimates", made.key), "estimates");
    assert.equal(hidden.status, 404);
    assert.deepEqual(await hidden.json(), { error: "not_found" });
    await grant(q, "mod-on", "ada", "module.switch", "shop-a:estimate");
    await setModuleEnabled(q, admin, "estimate", true, "mod-on", LOCAL);

    const anon = await authorizeModuleApi(q, request("GET", "/api/v1/estimating/estimates"));
    assert.equal(anon.ok, false);
    if (anon.ok) return;
    assert.equal(anon.response.status, 401);
    assert.deepEqual(await anon.response.json(), { error: "unauthorized" });
    const inUrl = await authorizeModuleApi(
      q,
      new Request(`https://shop.example/api/v1/estimating/estimates?access=${made.key}`),
    );
    assert.equal(inUrl.ok, false);

    const gate = await authorizeModuleApi(q, request("GET", "/api/v1/estimating/estimates", made.key));
    assert.equal(gate.ok, true);
    if (!gate.ok) return;
    const list = await dispatchEstimating(q, gate.credential, request("GET", "/api/v1/estimating/estimates", made.key), "estimates");
    assert.equal(list.status, 200);
    const listed = (await list.json()) as { data: { id: number; client: string; bid_state: string }[] };
    assert.deepEqual(listed.data.map((row) => row.id), [ours]);
    assert.equal(listed.data[0]!.client, "Pine Electric");
    assert.equal(listed.data[0]!.bid_state, "draft");
    assert.equal(JSON.stringify(listed).includes("crm_account_id"), false);

    const missing = await dispatchEstimating(
      q,
      gate.credential,
      request("GET", "/api/v1/estimating/estimates/999999", made.key),
      "estimates/999999",
    );
    const other = await dispatchEstimating(
      q,
      gate.credential,
      request("GET", `/api/v1/estimating/estimates/${theirs}`, made.key),
      `estimates/${theirs}`,
    );
    assert.equal(missing.status, 404);
    assert.equal(other.status, 404);
    assert.deepEqual(await missing.json(), await other.json());

    const posted = await dispatchEstimating(
      q,
      gate.credential,
      request("POST", "/api/v1/estimating/estimates", made.key),
      "estimates",
    );
    assert.equal(posted.status, 403);
    assert.deepEqual(await posted.json(), { error: "forbidden" });

    const lines = await dispatchEstimating(
      q,
      gate.credential,
      request("GET", `/api/v1/estimating/estimates/${ours}/lines`, made.key),
      `estimates/${ours}/lines`,
    );
    const lineBody = (await lines.json()) as { data: { description: string }[] };
    assert.deepEqual(lineBody.data.map((row) => row.description), ["Wire"]);

    const totalsRes = await dispatchEstimating(
      q,
      gate.credential,
      request("GET", `/api/v1/estimating/estimates/${ours}/totals`, made.key),
      `estimates/${ours}/totals`,
    );
    assert.equal(totalsRes.status, 200);
    const got = (await totalsRes.json()) as {
      direct: number;
      overhead: number;
      profit: number;
      tax: number;
      baseline: number;
      revised: number;
      changes: number;
      computed: string;
    };
    const ui = computeTotals(
      {
        overheadPct: 0.1,
        profitPct: 0.2,
        taxPct: 0.0825,
        taxExempt: false,
        businessPct: 0,
        businessTabs: [],
        overheadMode: "rate",
        overheadAmount: 0,
        profitMode: "rate",
        profitAmount: 0,
        businessMode: "rate",
        businessAmount: 0,
        businessFromSections: false,
        taxScope: "subtotal",
        taxMaterial: true,
        taxLabor: false,
        laborBasis: "percent",
        laborProfitPct: null,
        materialProfitPct: null,
        miscPct: 0,
        inhouseMethod: "hour",
        inhousePct: 0,
        fieldMethod: "hour",
        fieldPct: 0,
        sections: [],
      },
      [{ id: 1, projectId: ours, section: "Material", partNumber: "", description: "Wire", qty: 2, unit: "ea", unitCost: 50, sortOrder: 0, miscApplies: false }],
      [
        { id: 1, projectId: ours, number: "CO-1", title: "Add", amount: 10, status: "open", notes: "", createdAt: "", isTest: false },
        { id: 2, projectId: ours, number: "CO-2", title: "Void", amount: 99, status: "void", notes: "", createdAt: "", isTest: false },
      ],
    );
    assert.equal(got.computed, "server");
    assert.equal(got.direct, ui.direct);
    assert.equal(got.overhead, ui.overhead);
    assert.equal(got.profit, ui.profit);
    assert.equal(got.tax, ui.tax);
    assert.equal(got.baseline, ui.baseline);
    assert.equal(got.changes, ui.changes);
    assert.equal(got.revised, ui.revised);
    assert.equal(got.changes, 10);

    await q(
      `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
       values ('shop-a', $1, 'Gear', 1, true)`,
      [ours],
    );
    const sections = await dispatchEstimating(
      q,
      gate.credential,
      request("GET", `/api/v1/estimating/estimates/${ours}/sections`, made.key),
      `estimates/${ours}/sections`,
    );
    const sectionBody = (await sections.json()) as { data: { name: string }[] };
    assert.deepEqual(sectionBody.data.map((row) => row.name), ["Gear"]);

    const revisions = await dispatchEstimating(
      q,
      gate.credential,
      request("GET", `/api/v1/estimating/estimates/${ours}/revisions`, made.key),
      `estimates/${ours}/revisions`,
    );
    const revBody = (await revisions.json()) as { data: { rev: number; status: string }[] };
    assert.equal(revBody.data[0]!.status, "published");
    const oneRev = await dispatchEstimating(
      q,
      gate.credential,
      request("GET", `/api/v1/estimating/estimates/${ours}/revisions/1`, made.key),
      `estimates/${ours}/revisions/1`,
    );
    assert.equal(oneRev.status, 200);

    const audit = await q<{ n: number; path_template: string }>(
      `select count(*)::int as n, min(path_template) as path_template from api_audit`,
    );
    assert.ok(audit[0]!.n > 0);
    assert.equal(audit[0]!.path_template.includes("?"), false);
    assert.equal(JSON.stringify(audit).includes(made.key), false);
    await db.close?.();
  });
});
