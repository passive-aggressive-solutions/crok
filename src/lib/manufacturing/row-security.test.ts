/**
 * Row security (0261) on the shortage link, the Receiving and stock tables, and
 * the live pipeline log. Every check runs as a role that cannot bypass row
 * security, the way crok_app does. A shop transaction sets crok.shop_id.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Query } from "../approvals-settings.ts";
import { isModuleNotFound } from "../module-gate.ts";
import { eventsFromWebhook } from "../pipeline-live-core.ts";
import { readLiveEvents, writeLiveEvents } from "../pipeline-live-events.ts";
import { forgejoWebhookOk } from "../pipeline-live-webhook.ts";
import { listBomLines } from "./bom.ts";
import { sameConnectionShopRunner, sweepPoLate } from "./notify.ts";
import type { ManufacturingActor } from "./roles.ts";
import { createShortageRequests, linkedWorkOrders } from "./supply.ts";

const root = new URL("../../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const PARENTS = `
  create table time_segments (
    id serial primary key,
    user_id text not null,
    work_date date not null default current_date,
    hours double precision not null default 0
  );
  create table field_jobs (
    id serial primary key,
    user_id text,
    shop_id text,
    number text,
    name text,
    pm_employee_id int
  );
  create table employees (
    id serial primary key,
    shop_id text,
    user_id text,
    name text,
    role text,
    email text,
    active boolean default true
  );
  create table purchase_requests (
    id serial primary key,
    field_job_id int,
    status text,
    note text default '',
    requested_by text,
    requested_at timestamptz default now(),
    approved_by text,
    approved_at timestamptz,
    rejected_by text,
    rejected_at timestamptz,
    reject_reason text default '',
    ordered_by text,
    ordered_at timestamptz,
    order_ref text default '',
    vendor text default '',
    received_by text,
    received_at timestamptz,
    shop_id text,
    owner_user_id text,
    expected_on date,
    po_cost double precision
  );
  create table purchase_quotes (
    id serial primary key,
    request_id int,
    shop_id text,
    vendor text,
    amount double precision,
    note text default '',
    expected_on date,
    quoted_by text,
    quoted_at timestamptz default now(),
    picked boolean default false
  );
  create table purchase_receipt_lines (
    id serial primary key,
    request_id int,
    shop_id text,
    material_id int,
    qty double precision,
    note text default '',
    received_by text,
    received_at timestamptz default now()
  );
  create table job_cost_codes (
    id serial primary key,
    field_job_id int,
    code text,
    description text,
    is_default boolean default false,
    active boolean default true
  );
  create table job_estimate_lines (
    id serial primary key,
    line_no int,
    section text
  );
  create table job_materials (
    id serial primary key,
    field_job_id int,
    part_id int,
    part_number text default '',
    description text,
    unit text default 'ea',
    qty double precision,
    unit_cost double precision default 0,
    cost_code_id int,
    cost_code text default '',
    source_line_id int,
    source_member_part_id int,
    note text default '',
    status text default 'draft',
    request_id int,
    source_catalog text default '',
    updated_at timestamptz default now()
  );
  create table company_module (
    module_id text primary key,
    status text
  );
  create table shop_roles (
    shop_id text,
    slug text,
    label text default '',
    defaults text default ''
  );
  create table "user" (
    id text primary key,
    email text
  );
  create table parts (
    id serial primary key,
    part_number text,
    description text,
    vendor text default ''
  );
`;

const SHOP_TABLES = [
  "stock_locations", "stock_bins", "stock_items", "recv_pools", "recv_receipts",
  "recv_receipt_lines", "stock_ledger", "stock_adjustments", "purchase_shortage_links",
];

const editor: ManufacturingActor = { userId: "ed", role: "estimator", isOwner: false, access: { manufacture: "edit" } };
const zed: ManufacturingActor = { userId: "zed", role: "estimator", isOwner: false, access: { manufacture: "edit" } };

type Pg = {
  exec: (text: string) => Promise<unknown>;
  query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
};

/** Each statement in its own shop transaction, like shopScopedQuery. */
function perStatement(db: Pg, shopId: string, userId: string): Query {
  return async <T>(text: string, params?: unknown[]) => {
    await db.exec("begin");
    try {
      await db.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
      const rows = (await db.query<T>(text, params ?? [])).rows;
      await db.exec("commit");
      return rows;
    } catch (err) {
      await db.exec("rollback").catch(() => undefined);
      throw err;
    }
  };
}

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  for (const name of [
    "0247_work_orders.sql",
    "0248_work_order_bom.sql",
    "0249_work_order_routing.sql",
    "0250_ul_program.sql",
    "0251_qc_ncr.sql",
    "0253_mfg_notices.sql",
    "0254_receiving_stock.sql",
    "0255_pipeline_live.sql",
    "0257_mfg_purchasing.sql",
    "0261_mfg_pipeline_row_security.sql",
  ]) {
    await db.exec(read(`migrations/${name}`));
  }
  const su: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  await su(`insert into company_module (module_id, status) values ('manufacture', 'live'), ('material', 'live'), ('receiving', 'live')`);
  await su(
    `insert into employees (shop_id, user_id, name, role, email) values
      ('shop', 'ed', 'Editor', 'estimator', 'ed@example.test'),
      ('shop', 'bob', 'Buyer', 'Purchasing', 'bob@example.test'),
      ('shop', 'mgr', 'Lead', 'manufacturing_manager', 'mgr@example.test'),
      ('other', 'zed', 'Outsider', 'estimator', 'zed@example.test'),
      ('other', 'buy', 'Other buyer', 'Purchasing', 'buy@example.test')`,
  );
  await su(`insert into parts (id, part_number, description, vendor) values (1, 'CB-1', 'Breaker', 'North Supply')`);
  const order = async (shop: string, title: string) => {
    const wo = (await su<{ id: string }>(
      `insert into work_orders (shop_id, wo_type, kind, status, discipline, title)
       values ($1, 'general', 'stock', 'draft', 'electrical', $2) returning id`,
      [shop, title],
    ))[0];
    const line = (await su<{ id: string }>(
      `insert into work_order_bom_lines
         (shop_id, work_order_id, source, source_key, part_id, part_number, description, qty, unit)
       values ($1, $2, 'manual', 'cb', 1, 'CB-1', 'Breaker', 4, 'ea') returning id`,
      [shop, wo?.id],
    ))[0];
    return { wo: Number(wo?.id), line: Number(line?.id) };
  };
  const shop = await order("shop", "Shop panel");
  const other = await order("other", "Other panel");
  // The app login: no superuser, no BYPASSRLS, not the owner.
  await db.exec(`
    create role crok_rls_probe nologin nosuperuser nobypassrls;
    grant usage on schema public to crok_rls_probe;
    grant select, insert, update, delete on all tables in schema public to crok_rls_probe;
    grant usage, select, update on all sequences in schema public to crok_rls_probe;
    set role crok_rls_probe;
  `);
  const who = (await db.query<{ u: string }>(`select current_user as u`)).rows[0]?.u;
  assert.equal(who, "crok_rls_probe");
  const raw: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params ?? [])).rows;
  return { db: db as unknown as Pg, su, raw, shop, other, close: () => db.close() };
}

describe("row security 0261", () => {
  it("forces a shop policy on the nine stock tables and the shortage link, and an install policy on live events", () => {
    const sql = read("migrations/0261_mfg_pipeline_row_security.sql");
    for (const name of SHOP_TABLES) assert.match(sql, new RegExp(`'${name}'`));
    assert.match(sql, /force row level security/);
    assert.match(sql, /crok\.install_scope/);
    assert.doesNotMatch(sql, /\b(update|delete from|insert into|truncate)\b/i);
    assert.match(read("migrations/down/0261_mfg_pipeline_row_security.sql"), /no force row level security/);
    assert.match(read("src/lib/purchasing.ts"), /shopScopedQuery\(shopId, userId\)/);
    assert.match(read("src/lib/job-materials.ts"), /shopScopedQuery\(shopId, userId\)/);
    assert.match(read("src/lib/approvals.ts"), /withShopScope\(a\.shopId, context\.userId/);
    assert.doesNotMatch(read("src/lib/approvals.ts"), /withTransaction/);
    assert.match(read("src/lib/manufacturing/api.ts"), /shopScopedQuery\(shopId, userId\)/);
    assert.doesNotMatch(read("src/lib/manufacturing/api.ts"), /queryOf\(opened\.sql\)/);
    for (const file of ["src/lib/manufacturing/api.ts", "src/lib/manufacturing/receiving-api.ts", "src/lib/manufacturing/notify-api.ts", "src/lib/manufacturing/shipping-api.ts"]) {
      const text = read(file);
      const calls = text.split("inShopTransaction(").length - 1;
      const scoped = (text.match(/\{ shopId: (opened|desk)\.shopId, userId: context\.userId \}/g) ?? []).length;
      assert.equal(scoped, calls, `${file}: every inShopTransaction passes the shop`);
    }
    assert.match(read("scripts/job-tasks.mjs"), /runMfgNoticeSweep\(q, new Date\(\), inShop\)/);
    const store = read("src/lib/pipeline-live-store.ts");
    assert.match(store, /withInstallScope\(\(sql\) => writeLiveEvents/);
    assert.match(store, /withInstallScope\(\(sql\) => readLiveEvents/);
  });

  it("saves and lists shortage requests per shop, and hides them from another shop", async () => {
    const t = await openDb();
    try {
      // Without crok.shop_id the old pool path cannot write the link.
      await assert.rejects(
        () => createShortageRequests(t.raw, editor, "shop", t.shop.wo, [t.shop.line]),
        /row-level security|not found/i,
      );
      const inShop = sameConnectionShopRunner(t.raw);
      const made = await inShop("shop", (q) => createShortageRequests(q, editor, "shop", t.shop.wo, [t.shop.line]));
      if (isModuleNotFound(made)) assert.fail("shortage request");
      assert.equal(made.requests.length, 1);
      const requestId = made.requests[0]?.id ?? 0;

      const shopQ = perStatement(t.db, "shop", "ed");
      const links = await shopQ<{ n: number }>(`select count(*)::int as n from purchase_shortage_links`);
      assert.equal(links[0]?.n, 1);
      const lines = await listBomLines(shopQ, "shop", t.shop.wo);
      assert.equal(lines.find((line) => line.id === t.shop.line)?.supplyRequestId, requestId);
      const linked = await linkedWorkOrders(shopQ, "shop", [requestId]);
      assert.equal(linked.get(requestId)?.[0]?.id, t.shop.wo);

      // Another shop, and no shop at all, read nothing.
      const otherQ = perStatement(t.db, "other", "zed");
      assert.equal((await otherQ<{ n: number }>(`select count(*)::int as n from purchase_shortage_links`))[0]?.n, 0);
      assert.equal((await t.raw<{ n: number }>(`select count(*)::int as n from purchase_shortage_links`))[0]?.n, 0);
      assert.equal((await linkedWorkOrders(otherQ, "shop", [requestId])).size, 0);
      // A write for the wrong shop is refused by the policy.
      await assert.rejects(
        () => otherQ(
          `insert into purchase_shortage_links (shop_id, request_id, work_order_id, bom_line_id, qty, description)
           values ('shop', $1, $2, $3, 1, 'Breaker')`,
          [requestId, t.shop.wo, t.shop.line],
        ),
        /row-level security/i,
      );
      await assert.rejects(
        () => inShop("other", (q) => createShortageRequests(q, zed, "other", t.shop.wo, [t.shop.line])),
        /not found/i,
      );

      // The stock tables follow the same rule.
      await shopQ(`insert into stock_locations (shop_id, code, name) values ('shop', 'A', 'Aisle A')`);
      assert.equal((await shopQ<{ n: number }>(`select count(*)::int as n from stock_locations`))[0]?.n, 1);
      assert.equal((await otherQ<{ n: number }>(`select count(*)::int as n from stock_locations`))[0]?.n, 0);
      await assert.rejects(() => otherQ(`insert into stock_locations (shop_id, code, name) values ('shop', 'B', 'Aisle B')`), /row-level security/i);

      const forced = await t.su<{ relname: string; f: boolean; r: boolean }>(
        `select relname, relforcerowsecurity as f, relrowsecurity as r from pg_class where relname = any($1::text[])`,
        [[...SHOP_TABLES, "pipeline_live_events"]],
      );
      assert.equal(forced.length, SHOP_TABLES.length + 1);
      assert.equal(forced.every((row) => row.f && row.r), true);
    } finally {
      await t.close();
    }
  });

  it("sweeps late purchase orders one shop at a time and notifies each shop", async () => {
    const t = await openDb();
    try {
      await t.db.exec("reset role");
      for (const [shop, wo, line, ref] of [
        ["shop", t.shop.wo, t.shop.line, "PO-1"],
        ["other", t.other.wo, t.other.line, "PO-2"],
      ] as const) {
        const req = (await t.su<{ id: number }>(
          `insert into purchase_requests (field_job_id, status, requested_by, shop_id, order_ref, vendor, expected_on)
           values (null, 'ordered', 'ed', $1, $2, 'North Supply', '2026-11-01') returning id`,
          [shop, ref],
        ))[0];
        await t.su(
          `insert into purchase_shortage_links (shop_id, request_id, work_order_id, bom_line_id, qty, description)
           values ($1, $2, $3, $4, 4, 'Breaker')`,
          [shop, req?.id, wo, line],
        );
      }
      await t.db.exec("set role crok_rls_probe");
      // One cross-shop read with no shop set sees no links, which is why the sweep goes per shop.
      assert.equal((await t.raw<{ n: number }>(`select count(*)::int as n from purchase_shortage_links`))[0]?.n, 0);
      const late = await sweepPoLate(t.raw, new Date("2026-11-28T15:00:00Z"));
      assert.equal(late, 2);
      const events = await t.raw<{ shop_id: string; kind: string }>(
        `select shop_id, kind from mfg_event_outbox where kind = 'po.late' order by shop_id`,
      );
      assert.deepEqual(events.map((row) => row.shop_id), ["other", "shop"]);
      // A second run is deduped.
      assert.equal(await sweepPoLate(t.raw, new Date("2026-11-28T15:00:00Z")), 0);
      // The setting does not outlive the shop transaction.
      const left = await t.raw<{ v: string | null }>(`select current_setting('crok.shop_id', true) as v`);
      assert.equal(left[0]?.v ?? "", "");
    } finally {
      await t.close();
    }
  });

  it("ingests signed webhook events only in the install scope", async () => {
    const t = await openDb();
    try {
      const secret = "row-security-test-secret";
      const body = JSON.stringify({
        ref: "refs/heads/sbot/rls-0261",
        after: "dddddddddddddddddddddddddddddddddddddddd",
        commits: [{ message: "rls", timestamp: new Date().toISOString() }],
      });
      const sig = createHmac("sha256", secret).update(body, "utf8").digest("hex");
      const headers = { get: (name: string) => (name.toLowerCase() === "x-forgejo-signature" ? sig : null) };
      assert.equal(forgejoWebhookOk(secret, body, headers), true);
      const drafts = eventsFromWebhook({
        event: "push",
        forge: "forgejo",
        deliveryId: "rls-1",
        recordedAt: new Date().toISOString(),
        payload: JSON.parse(body) as unknown,
      });
      assert.ok(drafts.length >= 1);
      const sql = { query: t.raw };
      // A shop transaction (or no scope) cannot write or read the install log.
      const shopQ = perStatement(t.db, "shop", "ed");
      await assert.rejects(() => writeLiveEvents({ query: shopQ }, drafts), /row-level security/i);
      await assert.rejects(() => writeLiveEvents(sql, drafts), /row-level security/i);
      // The webhook path: one transaction with crok.install_scope = 'on'.
      await t.db.exec("begin");
      await t.raw(`select set_config('crok.install_scope', 'on', true)`);
      await writeLiveEvents(sql, drafts);
      const seen = await readLiveEvents(sql);
      await t.db.exec("commit");
      assert.equal(seen.length, drafts.length);
      assert.equal(seen[0]?.branch, "sbot/rls-0261");
      assert.equal((await readLiveEvents({ query: shopQ })).length, 0);
      assert.equal((await readLiveEvents(sql)).length, 0);
    } finally {
      await t.close();
    }
  });
});
