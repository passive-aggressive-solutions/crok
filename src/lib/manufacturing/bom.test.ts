import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Query } from "../approvals-settings.ts";
import {
  bomWriteAllowed,
  disciplineForKitText,
  groupKitDrafts,
  handoffKind,
  handoffKey,
  kitShortages,
  pickAllowed,
  type KitDraft,
} from "./bom-core.ts";
import {
  assignShellToWorkOrder,
  deleteBomLines,
  listBomLines,
  pickBomLine,
  sendToManufacturing,
  type StepGate,
} from "./bom.ts";

const migration247 = readFileSync(new URL("../../../migrations/0247_work_orders.sql", import.meta.url), "utf8");
const migration248 = readFileSync(new URL("../../../migrations/0248_work_order_bom.sql", import.meta.url), "utf8");

const PARENTS = `
  create table projects (
    id serial primary key,
    user_id text not null default 'owner',
    number text not null default '',
    name text not null default '',
    status text not null default 'estimate',
    bid_state text not null default 'draft'
  );
  create table field_jobs (
    id serial primary key,
    shop_id text,
    user_id text not null default 'owner',
    number text not null default '',
    name text not null default '',
    source_project_id int
  );
  create table estimate_builder_shells (
    id serial primary key,
    project_id int,
    name text not null default '',
    shell_type text not null default 'general'
  );
  create table estimate_builder_items (
    id serial primary key,
    project_id int,
    shell_id int,
    part_id int,
    part_number text not null default '',
    name text not null default '',
    qty double precision not null default 1,
    unit text not null default 'ea'
  );
  create table line_items (
    id serial primary key,
    project_id int,
    section text not null default 'Material',
    part_number text not null default '',
    description text not null default '',
    qty double precision not null default 1,
    unit text not null default 'ea',
    builder_item_id int
  );
  create table job_materials (
    id serial primary key,
    field_job_id int,
    part_id int,
    part_number text not null default '',
    description text not null,
    unit text not null default 'ea',
    qty double precision not null,
    cost_code text not null default '',
    status text not null default 'draft'
  );
  create table purchase_receipt_lines (
    id serial primary key,
    shop_id text not null,
    material_id int,
    qty double precision not null
  );
  create table employees (
    id serial primary key,
    shop_id text,
    user_id text
  );
  create table contract_reviews (
    id serial primary key,
    shop_id text not null,
    project_id int,
    project_name text not null default '',
    answers jsonb not null default '{}',
    status text not null default 'open'
  );
`;

const openGate: StepGate = { userId: "owner", grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } };
const closedGate: StepGate = { userId: "owner", grantId: "", env: { CROK_AUTH_MODE: "local" } };

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  await db.exec(migration247);
  await db.exec(migration248);
  await db.exec(migration248);
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return q;
}

function draft(partial: Partial<KitDraft> & Pick<KitDraft, "description" | "qty">): KitDraft {
  return {
    source: "shell",
    sourceKey: partial.sourceKey ?? "1",
    shellId: partial.shellId ?? 1,
    shellName: partial.shellName ?? "Main",
    text: partial.text ?? partial.description,
    materialId: partial.materialId ?? null,
    partId: partial.partId ?? null,
    partNumber: partial.partNumber ?? "",
    description: partial.description,
    qty: partial.qty,
    unit: partial.unit ?? "ea",
  };
}

describe("kit rules", () => {
  it("opens real work orders only for a won or accepted estimate", () => {
    assert.equal(handoffKind({ status: "won", bidState: "draft" }), "job");
    assert.equal(handoffKind({ status: "estimate", bidState: "accepted" }), "job");
    assert.equal(handoffKind({ status: "accepted", bidState: "draft" }), "job");
    assert.equal(handoffKind({ status: "estimate", bidState: "draft" }), "planning");
    assert.equal(handoffKind({ status: "estimate", bidState: "published" }), "planning");
    assert.equal(handoffKind({ status: "lost", bidState: "draft" }), "planning");
    assert.equal(handoffKey(4, 9, "electrical", "job"), "send:4:9:electrical:job");
    assert.equal(handoffKey(4, null, "other", "planning"), "send:4:0:other:planning");
    assert.equal(bomWriteAllowed("view"), false);
    assert.equal(bomWriteAllowed("edit"), true);
    assert.equal(bomWriteAllowed("none"), false);
  });

  it("groups one shell into several disciplines and skips a zero quantity", () => {
    assert.equal(disciplineForKitText("Dust collector"), "environmental");
    assert.equal(disciplineForKitText("PLC rack"), "controls");
    assert.equal(disciplineForKitText("Main breaker"), "electrical");
    assert.equal(disciplineForKitText("Conveyor motor"), "mechanical");
    assert.equal(disciplineForKitText("Bolt kit"), "other");
    const groups = groupKitDrafts([
      draft({ sourceKey: "1", description: "Conveyor motor", text: "conveyor motor", qty: 2 }),
      draft({ sourceKey: "2", description: "Breaker", text: "breaker", qty: 4 }),
      draft({ sourceKey: "3", shellId: 2, shellName: "Room", description: "Dust collector", text: "dust collector", qty: 1 }),
      draft({ sourceKey: "4", description: "Skip", qty: 0 }),
    ]);
    assert.equal(groups.length, 3);
    assert.equal(groups.filter((group) => group.shellId === 1).length, 2);
    assert.equal(groups.find((group) => group.discipline === "environmental")?.shellName, "Room");
  });

  it("splits received quantity across lines that share a purchasing id", () => {
    const rows = kitShortages(
      [
        { id: 1, qty: 4, materialId: 8 },
        { id: 2, qty: 4, materialId: 8 },
        { id: 3, qty: 2, materialId: null },
      ],
      new Map([[8, 5]]),
    );
    assert.deepEqual(rows.get(1), { onHand: 4, shortQty: 0, tone: "ok" });
    assert.deepEqual(rows.get(2), { onHand: 1, shortQty: 3, tone: "warn" });
    assert.deepEqual(rows.get(3), { onHand: 0, shortQty: 2, tone: "danger" });
    assert.equal(pickAllowed(4, 3, 2), "That pick is more than the line still needs.");
    assert.equal(pickAllowed(4, 1, 1), null);
  });
});

describe("send to manufacturing", () => {
  it("opens one real work order per discipline on each shell, and a draft stays planning", async () => {
    const q = await openDb();
    await q(`insert into employees (shop_id, user_id) values ('shop', 'owner')`);
    await q(`insert into projects (id, user_id, number, name, status, bid_state) values (1, 'owner', '000010-2026', 'Dock', 'won', 'accepted')`);
    await q(`insert into field_jobs (id, shop_id, user_id, number, name, source_project_id) values (7, 'shop', 'owner', '000010-2026', 'Dock', 1)`);
    await q(`insert into estimate_builder_shells (id, project_id, name, shell_type) values (3, 1, 'Line', 'conveyor'), (4, 1, 'Room', 'general')`);
    await q(
      `insert into estimate_builder_items (project_id, shell_id, part_number, name, qty, unit) values
       (1, 3, 'M-1', 'Conveyor motor', 2, 'ea'),
       (1, 3, 'E-1', 'Breaker', 4, 'ea'),
       (1, 4, 'H-1', 'Dust collector', 1, 'ea')`,
    );
    await q(
      `insert into line_items (project_id, section, part_number, description, qty, unit) values
       (1, 'Material', 'C-1', 'PLC rack', 1, 'ea'),
       (1, 'Labor', 'L-1', 'Install', 8, 'hr')`,
    );
    const sent = await sendToManufacturing(q, {
      shopId: "shop", userId: "owner", source: "estimate", projectId: 1, fieldJobId: null, shellId: null,
    }, openGate);
    assert.equal(sent.kind, "job");
    assert.equal(sent.outcome, "work_order");
    assert.equal(sent.workOrderIds.length, 4);
    const orders = await q<{ kind: string; status: string; discipline: string; shell_id: number | null }>(
      `select kind, status, discipline, shell_id from work_orders where shop_id = 'shop' order by discipline, shell_id`,
    );
    assert.equal(orders.every((row) => row.kind === "job" && row.status === "draft"), true);
    assert.deepEqual(orders.map((row) => row.discipline).sort(), ["controls", "electrical", "environmental", "mechanical"]);
    assert.equal(orders.filter((row) => row.shell_id === 3).length, 2);
    const again = await sendToManufacturing(q, {
      shopId: "shop", userId: "owner", source: "estimate", projectId: 1, fieldJobId: 7, shellId: null,
    }, openGate);
    assert.deepEqual(again.workOrderIds.sort(), sent.workOrderIds.sort());
    assert.equal(again.lineCount, 0);
    const lineCount = await q<{ n: number }>(`select count(*)::int as n from work_order_bom_lines`);
    assert.equal(Number(lineCount[0]?.n), 4);

    await q(`insert into projects (id, user_id, number, name, status, bid_state) values (2, 'owner', '000011-2026', 'Yard', 'estimate', 'draft')`);
    await q(`insert into estimate_builder_shells (id, project_id, name, shell_type) values (8, 2, 'Yard line', 'conveyor')`);
    await q(`insert into estimate_builder_items (project_id, shell_id, name, qty) values (2, 8, 'Conveyor motor', 1)`);
    const planned = await sendToManufacturing(q, {
      shopId: "shop", userId: "owner", source: "shell", projectId: null, fieldJobId: null, shellId: 8,
    }, openGate);
    assert.equal(planned.kind, "planning");
    assert.equal(planned.outcome, "planning");
    const planning = await q<{ kind: string; status: string; field_job_id: number | null }>(
      `select kind, status, field_job_id from work_orders where project_id = 2`,
    );
    assert.equal(planning.length, 1);
    assert.equal(planning[0]?.kind, "planning");
    assert.equal(planning[0]?.status, "planning");
    assert.equal(planning[0]?.field_job_id, null);

    await q(`update projects set status = 'won', bid_state = 'accepted' where id = 2`);
    await assert.rejects(
      sendToManufacturing(q, {
        shopId: "shop", userId: "owner", source: "estimate", projectId: 2, fieldJobId: null, shellId: null,
      }, openGate),
      /Open the job/,
    );
  });

  it("keeps the purchasing id, leaves that chain alone, and shorts against receipts", async () => {
    const q = await openDb();
    await q(`insert into employees (shop_id, user_id) values ('shop', 'owner')`);
    await q(`insert into projects (id, user_id, name, status, bid_state) values (3, 'owner', 'Mill', 'won', 'accepted')`);
    await q(`insert into field_jobs (id, shop_id, number, name, source_project_id) values (9, 'shop', '000009-2026', 'Mill', 3)`);
    await q(
      `insert into job_materials (id, field_job_id, part_number, description, qty, cost_code, status) values
       (40, 9, 'E-9', 'Breaker', 4, 'electrical', 'draft'),
       (41, 9, 'B-1', 'Bolt kit', 2, 'hardware', 'ordered')`,
    );
    await q(`insert into purchase_receipt_lines (shop_id, material_id, qty) values ('shop', 40, 1)`);
    const before = await q<{ id: number; status: string; qty: number }>(`select id, status, qty from job_materials order by id`);
    const sent = await sendToManufacturing(q, {
      shopId: "shop", userId: "owner", source: "job", projectId: null, fieldJobId: 9, shellId: null,
    }, openGate);
    assert.equal(sent.kind, "job");
    assert.equal(sent.workOrderIds.length, 2);
    const after = await q<{ id: number; status: string; qty: number }>(`select id, status, qty from job_materials order by id`);
    assert.deepEqual(after, before);
    const lines = (await Promise.all(sent.workOrderIds.map((id) => listBomLines(q, "shop", id)))).flat();
    const breaker = lines.find((line) => line.materialId === 40);
    const bolt = lines.find((line) => line.materialId === 41);
    assert.ok(breaker && bolt);
    assert.equal(breaker.stockItemId, null);
    assert.equal(breaker.binId, null);
    assert.equal(bolt.stockItemId, null);
    assert.equal(breaker.shortQty, 3);
    assert.equal(breaker.tone, "warn");
    assert.equal(bolt.shortQty, 2);
    assert.equal(bolt.tone, "danger");
    const requests = await q<{ n: number }>(`select count(*)::int as n from purchase_receipt_lines`);
    assert.equal(Number(requests[0]?.n), 1);
    const store = readFileSync(new URL("./bom.ts", import.meta.url), "utf8");
    assert.doesNotMatch(store, /insert into (purchase_|job_materials)/i);
    assert.doesNotMatch(store, /update job_materials/i);
  });

  it("drops a shell onto the matching work order and refuses a second copy", async () => {
    const q = await openDb();
    await q(`insert into employees (shop_id, user_id) values ('shop', 'owner')`);
    await q(`insert into projects (id, user_id, name, status, bid_state) values (5, 'owner', 'Bay', 'estimate', 'draft')`);
    await q(`insert into field_jobs (id, shop_id, number, name, source_project_id) values (11, 'shop', '000011-2026', 'Bay', 5)`);
    await q(`insert into estimate_builder_shells (id, project_id, name, shell_type) values (12, 5, 'Bay line', 'conveyor')`);
    await q(`insert into estimate_builder_items (project_id, shell_id, name, qty) values (5, 12, 'Conveyor motor', 2)`);
    const sent = await sendToManufacturing(q, {
      shopId: "shop", userId: "owner", source: "estimate", projectId: 5, fieldJobId: 11, shellId: null,
    }, openGate);
    assert.equal(sent.kind, "planning");
    const mechanicalId = sent.workOrderIds[0];
    assert.ok(mechanicalId);
    await q(
      `insert into work_orders (shop_id, wo_type, kind, status, discipline, title, field_job_id, project_id, shell_id, shell_name, created_by)
       values ('shop', 'general', 'planning', 'planning', 'electrical', 'Bay line · electrical', 11, 5, 12, 'Bay line', 'owner')`,
    );
    const electrical = await q<{ id: number }>(`select id from work_orders where project_id = 5 and discipline = 'electrical'`);
    await q(`delete from work_order_bom_lines where work_order_id = $1`, [mechanicalId]);
    const dropped = await assignShellToWorkOrder(q, "shop", mechanicalId, 12, openGate);
    assert.equal(dropped.lineCount, 1);
    const again = await assignShellToWorkOrder(q, "shop", mechanicalId, 12, openGate);
    assert.equal(again.lineCount, 0);
    const lines = await listBomLines(q, "shop", mechanicalId);
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.description, "Conveyor motor");
    await assert.rejects(assignShellToWorkOrder(q, "shop", Number(electrical[0]?.id), 12, openGate), /no kit lines/);
  });

  it("picks a line, and a bulk delete waits for step-up", async () => {
    const q = await openDb();
    await q(`insert into employees (shop_id, user_id) values ('shop', 'owner')`);
    await q(`insert into projects (id, user_id, name, status) values (6, 'owner', 'Shop', 'won')`);
    await q(`insert into field_jobs (id, shop_id, number, name, source_project_id) values (12, 'shop', '000012-2026', 'Shop', 6)`);
    await q(
      `insert into job_materials (field_job_id, description, qty, cost_code) values
       (12, 'Breaker', 4, 'electrical'),
       (12, 'Bolt kit', 2, 'hardware')`,
    );
    const sent = await sendToManufacturing(q, {
      shopId: "shop", userId: "owner", source: "job", projectId: 6, fieldJobId: 12, shellId: null,
    }, openGate);
    const lines = (await Promise.all(sent.workOrderIds.map((id) => listBomLines(q, "shop", id)))).flat();
    const breaker = lines.find((line) => line.description === "Breaker");
    assert.ok(breaker);
    const picked = await pickBomLine(q, "shop", "owner", breaker.id, 1);
    assert.equal(picked.pickedQty, 1);
    await assert.rejects(pickBomLine(q, "shop", "owner", breaker.id, 4), /still needs/);
    const host = Number((await q<{ work_order_id: number }>(`select work_order_id from work_order_bom_lines where id = $1`, [breaker.id]))[0]?.work_order_id);
    await q(
      `insert into work_order_bom_lines (shop_id, work_order_id, source, source_key, description, qty)
       values ('shop', $1, 'manual', 'extra', 'Spare bolt', 1)`,
      [host],
    );
    const ids = (await listBomLines(q, "shop", host)).map((line) => line.id);
    assert.ok(ids.length >= 2);
    await assert.rejects(deleteBomLines(q, "shop", host, ids, closedGate, true), /Confirm with your sign-in method/);
    assert.equal((await listBomLines(q, "shop", host)).length, ids.length);
    const removed = await deleteBomLines(q, "shop", host, [ids[0]!], closedGate, false);
    assert.equal(removed.deleted, 1);
    const wiped = await deleteBomLines(q, "shop", host, ids, openGate, true);
    assert.ok(wiped.deleted >= 1);
  });

  it("refuses a send that has no step-up grant and writes nothing", async () => {
    const q = await openDb();
    await q(`insert into employees (shop_id, user_id) values ('shop', 'owner')`);
    await q(`insert into projects (id, user_id, name, status, bid_state) values (8, 'owner', 'Gate', 'estimate', 'draft')`);
    await q(`insert into line_items (project_id, section, description, qty) values (8, 'Material', 'Bolt kit', 1)`);
    await assert.rejects(
      sendToManufacturing(q, {
        shopId: "shop", userId: "owner", source: "estimate", projectId: 8, fieldJobId: null, shellId: null,
      }, closedGate),
      /Confirm with your sign-in method/,
    );
    const orders = await q<{ n: number }>(`select count(*)::int as n from work_orders`);
    assert.equal(Number(orders[0]?.n), 0);
  });

  it("keeps the kit routes behind sign-in and the step-up helper", () => {
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    for (const name of [
      "readWorkOrderBomFile",
      "sendToManufacturingFile",
      "assignShellToWorkOrderFile",
      "pickWorkOrderBomFile",
      "deleteWorkOrderBomFile",
    ]) {
      const start = api.indexOf(`export const ${name}`);
      assert.ok(start >= 0, name);
      const chain = api.slice(start, api.indexOf(".handler(", start));
      assert.match(chain, /authMiddleware/);
    }
    const send = api.slice(api.indexOf("export const sendToManufacturingFile"), api.indexOf("export const assignShellToWorkOrderFile"));
    assert.ok(send.indexOf("inShopTransaction") < send.indexOf("sendToManufacturing("));
    assert.match(send, /manufactureLevel/);
    const remove = api.slice(api.indexOf("export const deleteWorkOrderBomFile"));
    assert.match(remove, /deleteBomLines/);
    assert.match(readFileSync(new URL("./bom.ts", import.meta.url), "utf8"), /manufacture\.bom-import/);
    assert.match(readFileSync(new URL("./bom.ts", import.meta.url), "utf8"), /manufacture\.bom-delete/);
    assert.match(migration248, /stock_item_id/);
    assert.match(migration248, /bin_id/);
    const registry = readFileSync(new URL("../company-archive-registry.ts", import.meta.url), "utf8");
    for (const table of ["work_order_bom_lines", "work_order_bom_picks", "work_order_handoffs", "work_order_handoff_orders"]) {
      assert.match(registry, new RegExp(`table\\("${table}", "manufacture"\\)`));
    }
    const ui = readFileSync(new URL("../../components/work-order-bom.tsx", import.meta.url), "utf8");
    assert.match(ui, /data-testid="manufacture-bom"/);
    assert.match(ui, /data-testid="manufacture-send"/);
    assert.match(ui, /data-testid="manufacture-pick"/);
    assert.match(ui, /StatusDot/);
    assert.doesNotMatch(ui, /\b(?:text|bg|border)-(?:red|green|amber|brown)-\d/);
  });
});
