/**
 * Shipping: stock-out, kit-pick bins, the negative-stock guard, tenancy,
 * module-off fallbacks, the proof scan, and the job notice.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Query } from "../approvals-settings.ts";
import { installFileScan } from "../file-scan.ts";
import { isModuleNotFound } from "../module-gate.ts";
import { pickBomLine } from "./bom.ts";
import { runMfgNoticeSweep, setMfgNoticeMailer } from "./notify.ts";
import {
  nextShipmentStatus,
  shipmentLeafMenu,
  shipmentStatusLabel,
  stockOutBlock,
  STOCK_OFF_NOTE,
  MANUFACTURE_OFF_NOTE,
} from "./shipping-core.ts";
import {
  addShipmentPod,
  createShipment,
  deleteShipments,
  deliverShipment,
  openShipping,
  packShipment,
  readShippingDesk,
  shipShipment,
  ShippingDenied,
  type StepGate,
} from "./shipping.ts";
import type { ManufacturingActor } from "./roles.ts";

const root = new URL("../../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const PARENTS = `
  create table time_segments (
    id serial primary key,
    user_id text not null,
    work_date date not null default current_date,
    hours double precision not null default 0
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
  create table field_jobs (
    id serial primary key,
    user_id text,
    shop_id text,
    number text,
    name text,
    pm_employee_id int
  );
  create table purchase_requests (
    id serial primary key,
    field_job_id int,
    shop_id text,
    status text,
    vendor text default '',
    order_ref text default ''
  );
  create table purchase_receipt_lines (
    id serial primary key,
    request_id int,
    shop_id text,
    material_id int,
    qty double precision,
    note text default ''
  );
  create table job_materials (
    id serial primary key,
    field_job_id int,
    request_id int,
    part_number text default '',
    description text not null,
    unit text default 'ea',
    qty double precision not null,
    status text default 'ordered'
  );
  create table company_module (
    module_id text primary key,
    status text,
    installed boolean not null default false,
    ready boolean not null default false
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
`;

const demo: StepGate = { userId: "ada", grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } };
const locked: StepGate = { userId: "ada", grantId: "", env: { CROK_AUTH_MODE: "local" } };
const admin: ManufacturingActor = { userId: "ada", role: "owner", isOwner: true, access: {} };
const editor: ManufacturingActor = { userId: "ed", role: "clerk", isOwner: false, access: { shipping: "edit" } };
const viewer: ManufacturingActor = { userId: "vie", role: "clerk", isOwner: false, access: { shipping: "view" } };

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
    "0273_shipping.sql",
  ]) {
    await db.exec(read(`migrations/${name}`));
  }
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  await q(
    `insert into company_module (module_id, status, installed, ready) values
      ('shipping', 'live', true, true),
      ('receiving', 'live', true, true),
      ('manufacture', 'live', true, true)`,
  );
  const pam = await q<{ id: number }>(
    `insert into employees (shop_id, user_id, name, role, email) values
      ('shop', 'pam', 'Pat', 'estimator', 'pam@example.test') returning id`,
  );
  await q(
    `insert into employees (shop_id, user_id, name, role, email) values
      ('shop', 'ada', 'Ada', 'manufacturing_manager', 'ada@example.test'),
      ('shop', 'sam', 'Sam', 'shipping', 'sam@example.test'),
      ('other', 'zed', 'Zed', 'shipping', 'zed@example.test')`,
  );
  await q(
    `insert into "user" (id, email) values ('pam', 'pam@example.test'), ('ada', 'ada@example.test'), ('sam', 'sam@example.test')`,
  );
  await q(
    `insert into shop_roles (shop_id, slug, label) values
      ('shop', 'estimator', 'Estimator'),
      ('shop', 'manufacturing_manager', 'Manufacturing Manager'),
      ('shop', 'shipping', 'Shipping')`,
  );
  await q(
    `insert into field_jobs (id, shop_id, user_id, number, name, pm_employee_id) values
      (7, 'shop', 'ada', '000001-2026', 'North dock', $1)`,
    [pam[0]?.id],
  );
  const loc = await q<{ id: number }>(
    `insert into stock_locations (shop_id, code, name) values ('shop', 'DOCK', 'Dock') returning id`,
  );
  const bin = await q<{ id: number }>(
    `insert into stock_bins (shop_id, location_id, code, name) values ('shop', $1, 'A1', 'A1') returning id`,
    [loc[0]?.id],
  );
  const other = await q<{ id: number }>(
    `insert into stock_bins (shop_id, location_id, code, name) values ('shop', $1, 'B1', 'B1') returning id`,
    [loc[0]?.id],
  );
  const item = await q<{ id: number }>(
    `insert into stock_items (shop_id, part_number, description, unit) values ('shop', 'PN-1', 'Panel', 'ea') returning id`,
  );
  await q(
    `insert into stock_ledger (shop_id, stock_item_id, location_id, bin_id, qty, kind, created_by)
     values ('shop', $1, $2, $3, 10, 'putaway', 'ada')`,
    [item[0]?.id, loc[0]?.id, bin[0]?.id],
  );
  const wo = await q<{ id: number }>(
    `insert into work_orders (shop_id, wo_type, kind, status, discipline, title, field_job_id, created_by)
     values ('shop', 'general', 'job', 'complete', 'electrical', 'Panel A', 7, 'ada') returning id`,
  );
  await q(
    `insert into work_order_bom_lines
       (shop_id, work_order_id, source, source_key, part_number, description, qty, unit, stock_item_id, bin_id)
     values ('shop', $1, 'manual', 'panel', 'PN-1', 'Panel', 5, 'ea', $2, $3)`,
    [wo[0]?.id, item[0]?.id, bin[0]?.id],
  );
  return {
    db,
    q,
    loc: Number(loc[0]?.id),
    bin: Number(bin[0]?.id),
    other: Number(other[0]?.id),
    item: Number(item[0]?.id),
    wo: Number(wo[0]?.id),
  };
}

async function onHand(q: Query, item: number, bin: number): Promise<number> {
  const rows = await q<{ qty: string | number }>(
    `select coalesce(sum(qty), 0) as qty from stock_ledger where stock_item_id = $1 and bin_id = $2`,
    [item, bin],
  );
  return Number(rows[0]?.qty) || 0;
}

describe("shipping rules", () => {
  it("names each status in words and hides the actions a level cannot use", () => {
    assert.equal(shipmentStatusLabel("shipped"), "Shipped");
    assert.equal(shipmentStatusLabel("draft"), "Draft");
    assert.equal(nextShipmentStatus("draft", "pack"), "packed");
    assert.equal(nextShipmentStatus("packed", "ship"), "shipped");
    assert.equal(nextShipmentStatus("shipped", "deliver"), "delivered");
    assert.equal(nextShipmentStatus("shipped", "cancel"), null);
    assert.equal(stockOutBlock(1, 2, false), "That bin does not have enough on hand.");
    assert.equal(stockOutBlock(1, 2, true), null);
    assert.equal(shipmentLeafMenu("view", "packed").some((item) => item.id === "ship"), false);
    assert.equal(shipmentLeafMenu("edit", "packed").some((item) => item.id === "ship"), false);
    assert.equal(shipmentLeafMenu("admin", "packed").some((item) => item.id === "ship"), true);
    const shipped = shipmentLeafMenu("admin", "shipped");
    assert.deepEqual(shipped.map((item) => item.label), ["Open", "Print packing list", "Print bill of lading", "Mark delivered"]);
    const draft = shipmentLeafMenu("admin", "draft");
    assert.equal(draft.at(-1)?.id, "delete");
    assert.equal(draft.find((item) => item.id === "void")?.separator, true);
    assert.match(read("migrations/0273_shipping.sql"), /0273/);
    assert.match(read("migrations/0273_shipping.sql"), /0156 is reserved/);
    assert.match(read("migrations/0273_shipping.sql"), /0178 is unused/);
    assert.match(read("migrations/down/0273_shipping.sql"), /drop table if exists shipments/);
    assert.equal(read("migrations/0273_shipping.sql").includes("expires_at"), false);
    assert.match(read("src/lib/manufacturing/shipping.ts"), /requireCleanUpload/);
    assert.match(read("src/lib/company-archive-registry.ts"), /table\("shipments", "shipping"\)/);
    assert.match(read("src/lib/company-archive-registry.ts"), /table\("shipment_pod", "shipping", \[bytea\("data"\)\]\)/);
  });
});

describe("shipping stock and notices", () => {
  it("posts a stock-out, a kit pick from a bin, and tells the job project manager", async () => {
    const { q, bin, item, wo } = await openDb();
    const line = await q<{ id: number }>(`select id from work_order_bom_lines where work_order_id = $1`, [wo]);
    const picked = await pickBomLine(q, "shop", "ada", Number(line[0]?.id), 2, { binId: bin });
    assert.equal(picked.pickedQty, 2);
    const kit = await q<{ qty: string | number; kind: string; bin_id: string | number }>(
      `select qty, kind, bin_id from stock_ledger where kind = 'kit_pick'`,
    );
    assert.equal(kit.length, 1);
    assert.equal(Number(kit[0]?.qty), -2);
    assert.equal(Number(kit[0]?.bin_id), bin);
    assert.equal(await onHand(q, item, bin), 8);

    const made = await createShipment(q, admin, "shop", {
      source: "wo",
      workOrderId: wo,
      jobId: null,
      workOrderIds: [],
      carrier: "North line",
      service: "Ground",
      shipToKind: "job_site",
      shipToName: "North dock",
      shipToLine1: "1 Dock Street",
      shipToLine2: "",
      shipToCity: "Louisville",
      shipToRegion: "KY",
      shipToPostal: "40201",
      note: "",
      lines: [{ description: "Panel", qty: 3, unit: "ea", partNumber: "PN-1", stockItemId: item, binId: bin, workOrderId: wo }],
    });
    assert.equal(made.statusLabel, "Draft");
    assert.equal(made.jobId, 7);
    const packed = await packShipment(q, admin, "shop", made.id);
    assert.equal(packed.status, "packed");
    await addTracking(q, made.id);
    const shipped = await shipShipment(q, admin, "shop", made.id, false, demo);
    assert.equal(shipped.statusLabel, "Shipped");
    assert.equal(await onHand(q, item, bin), 5);
    const out = await q<{ qty: string | number }>(`select qty from stock_ledger where kind = 'ship'`);
    assert.equal(Number(out[0]?.qty), -3);
    const order = await q<{ status: string }>(`select status from work_orders where id = $1`, [wo]);
    assert.equal(order[0]?.status, "shipped");

    const event = await q<{ kind: string; href: string; recipient_ids: string }>(
      `select kind, href, recipient_ids::text as recipient_ids from mfg_event_outbox where kind = 'shipment.shipped'`,
    );
    assert.equal(event[0]?.kind, "shipment.shipped");
    assert.match(event[0]?.href ?? "", /\/shipping\?shipment=/);
    assert.match(event[0]?.recipient_ids ?? "", /pam/);

    setMfgNoticeMailer(async () => {});
    try {
      const sweep = await runMfgNoticeSweep(q, new Date("2099-01-01T12:00:00Z"));
      assert.equal(sweep.closed, false);
      const note = await q<{ user_id: string; kind: string; href: string }>(
        `select user_id, kind, href from mfg_notifications where user_id = 'pam'`,
      );
      assert.equal(note[0]?.kind, "shipment.shipped");
      assert.match(note[0]?.href ?? "", /\/shipping\?shipment=/);
    } finally {
      setMfgNoticeMailer(null);
    }

    await assert.rejects(() => shipShipment(q, viewer, "shop", made.id, false, demo), (err) => err instanceof ShippingDenied);
    await assert.rejects(() => shipShipment(q, editor, "shop", made.id, false, demo), (err) => err instanceof ShippingDenied);
    const delivered = await deliverShipment(q, admin, "shop", made.id);
    assert.equal(delivered.statusLabel, "Delivered");
    const deliveredEvent = await q<{ n: number }>(
      `select count(*)::int as n from mfg_event_outbox where kind = 'shipment.delivered'`,
    );
    assert.equal(deliveredEvent[0]?.n, 1);
  });

  it("refuses a negative bin unless an admin steps up, and logs the override", async () => {
    const { q, bin, item, wo } = await openDb();
    const made = await createShipment(q, admin, "shop", emptyDraft(wo, item, bin, 11));
    await packShipment(q, admin, "shop", made.id);
    await assert.rejects(() => shipShipment(q, admin, "shop", made.id, false, demo), /enough on hand/);
    assert.equal(await onHand(q, item, bin), 10);
    await assert.rejects(() => shipShipment(q, admin, "shop", made.id, true, locked), /Confirm with your sign-in method/);
    assert.equal(await onHand(q, item, bin), 10);
    const shipped = await shipShipment(q, admin, "shop", made.id, true, demo);
    assert.equal(shipped.status, "shipped");
    assert.equal(await onHand(q, item, bin), -1);
    const log = await q<{ n: number }>(`select count(*)::int as n from stock_override_log where source = 'ship'`);
    assert.equal(log[0]?.n, 1);
  });

  it("still ships when Manufacture or Receiving is off, and does not post a ledger", async () => {
    const { q, item, bin } = await openDb();
    await q(`update company_module set status = 'planned' where module_id = 'manufacture'`);
    const adhoc = await createShipment(q, admin, "shop", {
      ...emptyDraft(0, null, null, 1),
      source: "adhoc",
      workOrderId: null,
      lines: [{ description: "Crate", qty: 1, unit: "ea" }],
    });
    assert.equal(adhoc.source, "adhoc");
    const job = await createShipment(q, admin, "shop", {
      ...emptyDraft(0, null, null, 1),
      source: "job",
      jobId: 7,
      workOrderId: null,
      lines: [{ description: "Crate", qty: 1, unit: "ea" }],
    });
    assert.equal(job.jobId, 7);
    await assert.rejects(
      () => createShipment(q, admin, "shop", emptyDraft(1, item, bin, 1)),
      new RegExp(MANUFACTURE_OFF_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );

    await q(`update company_module set status = 'live' where module_id = 'manufacture'`);
    await q(`update company_module set status = 'planned' where module_id = 'receiving'`);
    const desk = await readShippingDesk(q, admin, "shop");
    assert.equal(desk.stockLive, false);
    assert.match(desk.stockNote, /not posted to the stock ledger/);
    const made = await createShipment(q, admin, "shop", {
      ...emptyDraft(0, item, bin, 4),
      source: "adhoc",
      workOrderId: null,
      lines: [{ description: "Crate", qty: 4, unit: "ea", stockItemId: item, binId: bin }],
    });
    assert.equal(made.lines[0]?.stockItemId, null);
    await packShipment(q, admin, "shop", made.id);
    const shipped = await shipShipment(q, admin, "shop", made.id, false, demo);
    assert.equal(shipped.stockNote, STOCK_OFF_NOTE);
    const posted = await q<{ n: number }>(`select count(*)::int as n from stock_ledger where kind = 'ship'`);
    assert.equal(posted[0]?.n, 0);
    assert.equal(isModuleNotFound(await openShipping({ query: q }, viewer, "view")), false);
    await q(`update company_module set status = 'planned' where module_id = 'shipping'`);
    assert.equal(isModuleNotFound(await openShipping({ query: q }, admin, "view")), true);
  });

  it("scans a proof file and keeps it with no expiry", async () => {
    const { q } = await openDb();
    const made = await createShipment(q, admin, "shop", {
      ...emptyDraft(0, null, null, 1),
      source: "adhoc",
      workOrderId: null,
      lines: [{ description: "Crate", qty: 1, unit: "ea" }],
    });
    await packShipment(q, editor, "shop", made.id);
    await shipShipment(q, admin, "shop", made.id, false, demo);
    let scans = 0;
    installFileScan(async () => {
      scans += 1;
      return "clean";
    });
    try {
      const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
      const saved = await addShipmentPod(q, editor, "shop", made.id, "proof.png", png);
      assert.equal(scans, 1);
      assert.equal(saved.filename, "proof.png");
      const stored = await q<{ n: number }>(`select count(*)::int as n from shipment_pod`);
      assert.equal(stored[0]?.n, 1);
      installFileScan(async () => "infected");
      await assert.rejects(() => addShipmentPod(q, editor, "shop", made.id, "bad.png", png), /virus scan/);
      assert.equal((await q<{ n: number }>(`select count(*)::int as n from shipment_pod`))[0]?.n, 1);
    } finally {
      installFileScan(null);
    }
    const expiry = await q<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
        where table_name = 'shipment_pod' and column_name like '%expir%'`,
    );
    assert.equal(expiry[0]?.n, 0);
  });

  it("isolates one shop from another", async () => {
    const { db, q } = await openDb();
    await q(
      `insert into shipments (shop_id, number, source, status, created_by) values ('shop', 'SHP-000099', 'adhoc', 'draft', 'ada')`,
    );
    await q(
      `insert into shipments (shop_id, number, source, status, created_by) values ('other', 'SHP-000099', 'adhoc', 'draft', 'zed')`,
    );
    await db.exec(`
      create role ship_probe nologin nosuperuser nobypassrls;
      grant usage on schema public to ship_probe;
      grant select, insert, update, delete on all tables in schema public to ship_probe;
      grant usage, select, update on all sequences in schema public to ship_probe;
    `);
    const asShop = async <T extends Record<string, unknown>>(shopId: string, text: string, params?: unknown[]): Promise<T[]> => {
      await db.exec("begin");
      try {
        await db.query(`select set_config('crok.shop_id', $1, true)`, [shopId]);
        await db.query(`set local role ship_probe`);
        const rows = (await db.query<T>(text, params)).rows;
        await db.exec("commit");
        return rows;
      } catch (err) {
        await db.exec("rollback");
        throw err;
      }
    };
    const shopRows = await asShop("shop", `select count(*)::int as n from shipments`);
    const otherRows = await asShop("other", `select count(*)::int as n from shipments`);
    assert.equal(Number(shopRows[0]?.n), 1);
    assert.equal(Number(otherRows[0]?.n), 1);
    await assert.rejects(
      () => asShop("other", `insert into shipments (shop_id, number, source, created_by) values ('shop', 'SHP-000100', 'adhoc', 'zed')`),
      /row-level security/i,
    );
  });

  it("rolls the shipping tables back and leaves a put-away in place", async () => {
    const { db, q, item, loc, bin } = await openDb();
    await q(`update work_orders set status = 'shipped' where shop_id = 'shop'`);
    await q(
      `insert into stock_ledger (shop_id, stock_item_id, location_id, bin_id, qty, kind, created_by)
       values ('shop', $1, $2, $3, -1, 'ship', 'ada')`,
      [item, loc, bin],
    );
    await db.exec(read("migrations/down/0273_shipping.sql"));
    const gone = await q<{ ok: boolean }>(`select to_regclass('public.shipments') is null as ok`);
    assert.equal(gone[0]?.ok, true);
    const status = await q<{ status: string }>(`select status from work_orders`);
    assert.equal(status[0]?.status, "complete");
    const kinds = await q<{ kind: string }>(`select kind from stock_ledger order by id`);
    assert.deepEqual(kinds.map((row) => row.kind), ["putaway"]);
    await assert.rejects(
      q(`update work_orders set status = 'shipped'`),
      /check constraint|violates check/i,
    );
  });

  it("asks for the passkey before a bulk delete", async () => {
    const { q } = await openDb();
    const first = await createShipment(q, admin, "shop", {
      ...emptyDraft(0, null, null, 1),
      source: "adhoc",
      workOrderId: null,
      lines: [{ description: "One", qty: 1, unit: "ea" }],
    });
    const second = await createShipment(q, admin, "shop", {
      ...emptyDraft(0, null, null, 1),
      source: "adhoc",
      workOrderId: null,
      lines: [{ description: "Two", qty: 1, unit: "ea" }],
    });
    await assert.rejects(() => deleteShipments(q, admin, "shop", [first.id, second.id], true, locked), /Confirm with your sign-in method/);
    const kept = await deleteShipments(q, admin, "shop", [first.id, second.id], true, demo);
    assert.equal(kept.deleted, 2);
  });
});

function emptyDraft(wo: number, item: number | null, bin: number | null, qty: number) {
  return {
    source: "wo" as const,
    workOrderId: wo,
    jobId: null,
    workOrderIds: [] as number[],
    carrier: "",
    service: "",
    shipToKind: "free" as const,
    shipToName: "",
    shipToLine1: "",
    shipToLine2: "",
    shipToCity: "",
    shipToRegion: "",
    shipToPostal: "",
    note: "",
    lines: [{
      description: "Panel",
      qty,
      unit: "ea",
      partNumber: "PN-1",
      stockItemId: item,
      binId: bin,
      workOrderId: wo || null,
    }],
  };
}

async function addTracking(q: Query, id: number) {
  const { addShipmentTracking, addShipmentPackage } = await import("./shipping.ts");
  await addShipmentTracking(q, admin, "shop", id, "1Z999");
  await addShipmentPackage(q, admin, "shop", {
    shipmentId: id,
    label: "1",
    weight: 12,
    weightUnit: "lb",
    length: 10,
    width: 8,
    height: 6,
    dimUnit: "in",
  });
}
