/**
 * Routing templates, the traveler, and time booked on a step.
 * The week totals and the weekend rule stay on hours and pay.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Query } from "../approvals-settings.ts";
import { weekPayTotals, type PayLine } from "../time-week.ts";
import { assertRoutingBooking, writeRoutingColumns } from "./time-link.ts";
import {
  groupImport,
  parseRoutingImport,
  routingLinkFromInput,
  routingMenu,
  routingSaveFields,
  travelerDocument,
} from "./routing-core.ts";
import {
  copyTemplateOntoWorkOrder,
  deleteRoutingTemplates,
  importRoutingTemplates,
  listWorkOrderSteps,
  readTraveler,
  saveRoutingTemplate,
  type StepGate,
} from "./routing.ts";

const migration247 = readFileSync(new URL("../../../migrations/0247_work_orders.sql", import.meta.url), "utf8");
const migration248 = readFileSync(new URL("../../../migrations/0248_work_order_bom.sql", import.meta.url), "utf8");
const migration249 = readFileSync(new URL("../../../migrations/0249_work_order_routing.sql", import.meta.url), "utf8");
const down249 = readFileSync(new URL("../../../migrations/down/0249_work_order_routing.sql", import.meta.url), "utf8");

const PARENTS = `
  create table field_jobs (
    id serial primary key,
    number text not null default '',
    name text not null default ''
  );
  create table time_segments (
    id serial primary key,
    user_id text not null,
    work_date date not null,
    hours double precision not null default 0,
    pay text not null default 'straight',
    charge text not null default 'job',
    field_job_id int
  );
  create table company_module (
    module_id text primary key,
    installed boolean not null default false,
    size text not null default 'shop',
    volume text not null default '',
    ready boolean not null default false,
    status text
  );
`;

const openGate: StepGate = { userId: "sam", grantId: "", env: { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" } };
const closedGate: StepGate = { userId: "sam", grantId: "", env: { CROK_AUTH_MODE: "local" } };

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  await db.exec(migration247);
  await db.exec(migration248);
  await db.exec(migration249);
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return q;
}

const owner = { userId: "sam", role: "owner", isOwner: true, isDeveloper: false, access: {} };
const none = { userId: "sam", role: "viewer", isOwner: false, isDeveloper: false, access: { manufacture: "none" } };

function weekLines(hours: PayLine[]): PayLine[] {
  return hours.map((line) => ({ ...line }));
}

describe("routing rules", () => {
  it("parses a template import and leaves an untouched time pick off the save", () => {
    const parsed = parseRoutingImport("mechanical | Panel build | Mount the backplate | Square the tub\n# note\n");
    assert.equal(parsed.error, null);
    assert.deepEqual(groupImport(parsed.rows), [{
      discipline: "mechanical",
      name: "Panel build",
      steps: [{ title: "Mount the backplate", detail: "Square the tub" }],
    }]);
    assert.equal(parseRoutingImport("other | Panel | Step").error?.includes("Discipline"), true);
    assert.deepEqual(routingSaveFields("", false), {});
    assert.deepEqual(routingSaveFields("", true), { workOrderId: null, routingStepId: null });
    assert.deepEqual(routingSaveFields("4:9", false), { workOrderId: 4, routingStepId: 9 });
    assert.deepEqual(routingLinkFromInput({}), { kind: "omit" });
    assert.deepEqual(routingLinkFromInput({ workOrderId: null, routingStepId: null }), { kind: "clear" });
    assert.deepEqual(routingLinkFromInput({ workOrderId: 4, routingStepId: 9 }), { kind: "set", workOrderId: 4, routingStepId: 9 });
    assert.throws(() => routingLinkFromInput({ workOrderId: 4 }), /together/);
    assert.deepEqual(routingMenu("view", "leaf").map((item) => item.id), ["open"]);
    assert.deepEqual(routingMenu("view", "folder"), []);
    assert.deepEqual(routingMenu("edit", "folder").map((item) => item.id), ["new", "import", "delete-all"]);
    const doc = travelerDocument({
      number: null,
      title: "Panel",
      discipline: "mechanical",
      woType: "general",
      jobLabel: "",
      steps: [{ stepNo: 1, title: "Mount", detail: "", status: "open" }],
      lines: [{ partNumber: "TB", description: "Terminal", qty: 2, unit: "ea", pickedQty: 0 }],
    });
    assert.deepEqual(doc.signOff, ["Operator", "Date", "QC"]);
    assert.equal(doc.number, "Draft");
    assert.equal(doc.lines[0]?.description, "Terminal");
  });

  it("stores templates, copies them, and keeps a booked step", async () => {
    const q = await openDb();
    await q(`insert into field_jobs (id, number, name) values (7, '000007-2026', 'Dock')`);
    const saved = await saveRoutingTemplate(q, "shop", "sam", {
      discipline: "mechanical",
      name: "Panel build",
      steps: [{ title: "Mount the backplate", detail: "Square the tub" }, { title: "Land the feeders", detail: "" }],
    }, null);
    assert.equal(saved.stepCount, 2);
    await q(
      `insert into work_orders (shop_id, wo_type, kind, status, discipline, title, field_job_id)
       values ('shop', 'general', 'job', 'released', 'mechanical', 'Dock panel', 7)`,
    );
    const order = await q<{ id: number }>(`select id from work_orders`);
    const copied = await copyTemplateOntoWorkOrder(q, "shop", Number(order[0]!.id), saved.id);
    assert.equal(copied.stepCount, 2);
    const steps = await listWorkOrderSteps(q, "shop", Number(order[0]!.id));
    assert.equal(steps[0]?.title, "Mount the backplate");
    await q(
      `insert into work_order_bom_lines (shop_id, work_order_id, source, source_key, description, qty)
       values ('shop', $1, 'manual', 'lug', 'Lug', 4)`,
      [order[0]!.id],
    );
    const traveler = await readTraveler(q, "shop", Number(order[0]!.id));
    assert.equal(traveler.steps.length, 2);
    assert.equal(traveler.lines[0]?.description, "Lug");
    assert.deepEqual([...traveler.signOff], ["Operator", "Date", "QC"]);
    await q(
      `insert into time_segments (user_id, work_date, hours, pay, field_job_id, work_order_id, routing_step_id)
       values ('sam', '2026-10-12', 8, 'straight', 7, $1, $2)`,
      [order[0]!.id, steps[0]!.id],
    );
    await assert.rejects(copyTemplateOntoWorkOrder(q, "shop", Number(order[0]!.id), saved.id), /Time is already on these steps/);
    const hours = await q<{ hours: number; pay: string }>(`select hours, pay from time_segments where user_id = 'sam'`);
    assert.equal(Number(hours[0]?.hours), 8);
    assert.equal(hours[0]?.pay, "straight");
    assert.equal((await listWorkOrderSteps(q, "shop", Number(order[0]!.id))).length, 2);
  });

  it("asks for step-up on import and bulk delete, and not on one template", async () => {
    const q = await openDb();
    const text = "electrical | Gear | Land power |\nelectrical | Gear | Torque lugs |\ncontrols | Panel | Wire the plc |";
    await assert.rejects(importRoutingTemplates(q, "shop", "sam", text, closedGate), /Confirm with your sign-in method/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from routing_templates`))[0]?.n, 0);
    const imported = await importRoutingTemplates(q, "shop", "sam", text, openGate);
    assert.equal(imported.templates, 2);
    assert.equal(imported.steps, 3);
    const ids = (await q<{ id: number }>(`select id from routing_templates order by id`)).map((row) => Number(row.id));
    await assert.rejects(deleteRoutingTemplates(q, "shop", ids, closedGate, true), /Confirm with your sign-in method/);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from routing_templates`))[0]?.n, 2);
    const one = await deleteRoutingTemplates(q, "shop", [ids[0]!], closedGate, false);
    assert.equal(one.deleted, 1);
    const rest = await deleteRoutingTemplates(q, "shop", ids, openGate, true);
    assert.equal(rest.deleted, 1);
  });
});

describe("time totals ignore the work order step", () => {
  const weekday: PayLine[] = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"].map((workDate) => ({
    workDate,
    hours: 8,
    pay: "straight" as const,
  }));
  const saturday: PayLine = { workDate: "2026-10-17", hours: 8, pay: "straight" };
  const under: PayLine[] = [
    { workDate: "2026-10-12", hours: 8, pay: "straight" },
    { workDate: "2026-10-13", hours: 8, pay: "straight" },
    { workDate: "2026-10-14", hours: 8, pay: "straight" },
    { workDate: "2026-10-15", hours: 8, pay: "straight" },
    saturday,
  ];

  it("keeps weekend hours straight until the week passes 40", () => {
    assert.deepEqual(weekPayTotals([...weekday, saturday], { weekStart: "2026-10-12", weekendOt: false }), { straight: 40, ot: 8 });
    assert.deepEqual(weekPayTotals(weekLines(under), { weekStart: "2026-10-12", weekendOt: false }), { straight: 40, ot: 0 });
    assert.deepEqual(weekPayTotals(weekLines(under), { weekStart: "2026-10-12", weekendOt: true }), { straight: 32, ot: 8 });
    const week = readFileSync(new URL("../time-week.ts", import.meta.url), "utf8");
    assert.doesNotMatch(week, /work_order_id|routing_step_id/);
    const time = readFileSync(new URL("../time.ts", import.meta.url), "utf8");
    const insert = time.slice(time.indexOf("insert into time_segments"), time.indexOf("returning id"));
    assert.match(insert, /user_id, work_date/);
    assert.doesNotMatch(insert, /work_order_id|routing_step_id/);
    const link = readFileSync(new URL("./time-link.ts", import.meta.url), "utf8");
    const write = link.slice(link.indexOf("update time_segments"), link.indexOf(";", link.indexOf("update time_segments")));
    assert.match(write, /set work_order_id = \$2, routing_step_id = \$3/);
    assert.doesNotMatch(write, /hours|pay/);
    const sheet = readFileSync(new URL("../../components/time-sheet.tsx", import.meta.url), "utf8");
    const pick = readFileSync(new URL("../../components/time-routing-pick.tsx", import.meta.url), "utf8");
    assert.match(sheet, /startReady\(\{/);
    assert.match(sheet, /TimeRoutingPick/);
    assert.match(pick, /data-testid="time-routing-step"/);
    assert.doesNotMatch(sheet.slice(sheet.indexOf("const ready = startReady"), sheet.indexOf("const ready = startReady") + 280), /routing/);
  });

  it("books a step without changing hours, pay, or the week split", async () => {
    const q = await openDb();
    await q(`insert into field_jobs (id, number, name) values (7, '000007-2026', 'Dock')`);
    await q(
      `insert into work_orders (shop_id, wo_type, kind, status, discipline, title, field_job_id)
       values ('shop', 'general', 'job', 'released', 'electrical', 'Dock panel', 7)`,
    );
    const orderId = Number((await q<{ id: number }>(`select id from work_orders`))[0]!.id);
    await q(
      `insert into work_order_routing_steps (shop_id, work_order_id, step_no, title)
       values ('shop', $1, 1, 'Land power')`,
      [orderId],
    );
    const stepId = Number((await q<{ id: number }>(`select id from work_order_routing_steps`))[0]!.id);
    const dates = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"];
    for (const workDate of dates) {
      await q(
        `insert into time_segments (user_id, work_date, hours, pay, field_job_id) values ('sam', $1, 8, 'straight', 7)`,
        [workDate],
      );
      await q(
        `insert into time_segments (user_id, work_date, hours, pay, field_job_id, work_order_id, routing_step_id)
         values ('pat', $1, 8, 'straight', 7, $2, $3)`,
        [workDate, orderId, stepId],
      );
    }
    const sam = await q<{ work_date: string; hours: number; pay: string }>(
      `select work_date::text, hours, pay from time_segments where user_id = 'sam' order by work_date`,
    );
    const pat = await q<{ work_date: string; hours: number; pay: string }>(
      `select work_date::text, hours, pay from time_segments where user_id = 'pat' order by work_date`,
    );
    const toLines = (rows: { work_date: string; hours: number; pay: string }[]): PayLine[] =>
      rows.map((row) => ({ workDate: String(row.work_date).slice(0, 10), hours: Number(row.hours), pay: row.pay === "ot" ? "ot" : "straight" }));
    assert.deepEqual(weekPayTotals(toLines(sam), { weekStart: "2026-10-12", weekendOt: false }), { straight: 40, ot: 8 });
    assert.deepEqual(
      weekPayTotals(toLines(pat), { weekStart: "2026-10-12", weekendOt: false }),
      weekPayTotals(toLines(sam), { weekStart: "2026-10-12", weekendOt: false }),
    );
    const samHours = Number((await q<{ hours: number }>(`select coalesce(sum(hours), 0)::float as hours from time_segments where user_id = 'sam'`))[0]?.hours);
    const patHours = Number((await q<{ hours: number }>(`select coalesce(sum(hours), 0)::float as hours from time_segments where user_id = 'pat'`))[0]?.hours);
    assert.equal(samHours, 48);
    assert.equal(patHours, samHours);
    const db = { query: q };
    await assert.rejects(
      assertRoutingBooking(db, owner, { shopId: "shop", fieldJobId: 7, workOrderId: orderId, routingStepId: stepId }),
      /Not found/,
    );
    const before = samHours;
    await q(`insert into company_module (module_id, status) values ('manufacture', 'live')`);
    await assert.rejects(
      assertRoutingBooking(db, none, { shopId: "shop", fieldJobId: 7, workOrderId: orderId, routingStepId: stepId }),
      /Not found/,
    );
    await assertRoutingBooking(db, owner, { shopId: "shop", fieldJobId: 7, workOrderId: orderId, routingStepId: stepId });
    const segment = Number((await q<{ id: number }>(`select id from time_segments where user_id = 'sam' order by id limit 1`))[0]!.id);
    await writeRoutingColumns(db, segment, "sam", orderId, stepId);
    const after = await q<{ hours: number; pay: string; work_order_id: number | null; routing_step_id: number | null }>(
      `select hours, pay, work_order_id, routing_step_id from time_segments where id = $1`,
      [segment],
    );
    assert.equal(Number(after[0]?.hours), 8);
    assert.equal(after[0]?.pay, "straight");
    assert.equal(Number(after[0]?.work_order_id), orderId);
    assert.equal(Number(after[0]?.routing_step_id), stepId);
    const sum = Number((await q<{ hours: number }>(`select coalesce(sum(hours), 0)::float as hours from time_segments where user_id = 'sam'`))[0]?.hours);
    assert.equal(sum, before);
    await writeRoutingColumns(db, segment, "sam", null, null);
    const cleared = await q<{ hours: number; pay: string; work_order_id: number | null }>(
      `select hours, pay, work_order_id from time_segments where id = $1`,
      [segment],
    );
    assert.equal(Number(cleared[0]?.hours), 8);
    assert.equal(cleared[0]?.pay, "straight");
    assert.equal(cleared[0]?.work_order_id, null);
  });

  it("keeps the routes behind sign-in and registers the tables", () => {
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    for (const name of [
      "listRoutingTemplatesFile",
      "saveRoutingTemplateFile",
      "deleteRoutingTemplatesFile",
      "importRoutingTemplatesFile",
      "readTravelerFile",
      "listJobRoutingStepsFile",
    ]) {
      const start = api.indexOf(`export const ${name}`);
      assert.ok(start >= 0, name);
      const next = api.indexOf("\nexport const ", start + 10);
      const body = api.slice(start, next < 0 ? undefined : next);
      assert.match(body.slice(0, body.indexOf(".handler(")), /authMiddleware/);
      assert.match(body, /manufactureLevel/);
      assert.match(body, /routingLevelAllows/);
    }
    const registry = readFileSync(new URL("../company-archive-registry.ts", import.meta.url), "utf8");
    for (const table of ["routing_templates", "routing_template_steps", "work_order_routing_steps"]) {
      assert.match(registry, new RegExp(`table\\("${table}", "manufacture"\\)`));
    }
    assert.match(migration249, /work_order_id bigint/);
    assert.match(migration249, /routing_step_id bigint/);
    assert.match(migration249, /0156 is reserved/);
    assert.match(down249, /drop column if exists routing_step_id/);
    assert.match(down249, /drop column if exists work_order_id/);
    const ui = readFileSync(new URL("../../components/routing-desk.tsx", import.meta.url), "utf8");
    const traveler = readFileSync(new URL("../../components/traveler-print.tsx", import.meta.url), "utf8");
    assert.match(ui, /data-testid="routing-editor"/);
    assert.match(ui, /StatusDot/);
    assert.match(traveler, /data-testid="traveler-sheet"/);
    assert.match(traveler, /signoff-/);
    assert.doesNotMatch(`${ui}\n${traveler}`, /\b(?:text|bg|border)-(?:red|green|amber|brown)-\d/);
    assert.match(readFileSync(new URL("./routing.ts", import.meta.url), "utf8"), /manufacture\.routing-import/);
    assert.match(readFileSync(new URL("./routing.ts", import.meta.url), "utf8"), /manufacture\.routing-delete/);
  });
});
