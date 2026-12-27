import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { listInvoices, type AcctViewer, type Query } from "./accounting-core.ts";
import {
  addSovLine,
  buildSov,
  createProgressBilling,
  g702Summary,
  getSov,
  listPayApps,
  listTemplates,
  progressDocument,
  saveTemplate,
  setCustomerTemplate,
  sovFromSections,
} from "./accounting-progress-core.ts";

const doug: AcctViewer = { userId: "doug", shopId: "doug", canEdit: true };
const reader: AcctViewer = { userId: "rita", shopId: "doug", canEdit: false };
const other: AcctViewer = { userId: "zed", shopId: "zed", canEdit: true };

describe("progress math", () => {
  it("SOV lines are marked up and add up exactly", () => {
    const lines = sovFromSections([{ section: "Labor", cost: 1000 }, { section: "Material", cost: 333.33 }, { section: "Empty", cost: 0 }], 0.1, 0.15);
    assert.equal(lines.length, 2);
    assert.equal(lines.reduce((a, l) => a + l.cents, 0), Math.round(133333 * 1.265));
    assert.equal(lines[0].cents, 126500);
  });
  it("G702 lines 1-9", () => {
    const g = g702Summary({ originalCents: 100000, changeOrderCents: 20000, completedStoredCents: 60000, retainageHeldCents: 6000, previousCertificatesCents: 27000 });
    assert.equal(g.contractSumCents, 120000);
    assert.equal(g.earnedLessRetainageCents, 54000);
    assert.equal(g.currentDueCents, 27000);
    assert.equal(g.balanceToFinishCents, 66000);
    assert.equal(g.percentComplete, 50);
  });
});

describe("progress billing (PGLite)", () => {
  let q: Query;
  let job: number;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec(readFileSync(join(dir, "0039_accounting_progress.sql"), "utf8")); // re-run is a no-op
    await db.exec(`create table if not exists "user" (id text primary key, name text, email text)`);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    // Lines belong to the bid, so they are written before the job is accepted.
    job = (await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status, overhead_pct, profit_pct) values ('doug', 2026, 1, '000001-2026', 'Mill roof', 'Acme', 'estimate', 0.1, 0.15) returning id`))[0].id;
    await q(`insert into line_items (user_id, project_id, section, description, qty, unit_cost, sort_order) values
      ('doug', $1, 'Labor', 'Crew', 10, 100, 1), ('doug', $1, 'Material', 'Panels', 1, 333.33, 2)`, [job]);
    await q(`update projects set status = 'job' where id = $1`, [job]);
    await q(`insert into change_orders (user_id, project_id, number, title, amount, status) values
      ('doug', $1, 'CO-1', 'Extra vent', 500, 'approved'), ('doug', $1, 'CO-2', 'Maybe', 900, 'open')`, [job]);
  });

  it("builds the SOV from the estimate and approved change orders", async () => {
    assert.equal(await buildSov(q, doug, job), 3);
    const sov = await getSov(q, doug, job);
    assert.deepEqual(sov.map((s) => [s.description, s.scheduledCents, s.source]), [
      ["Labor", 126500, "estimate"], ["Material", 42166, "estimate"], ["CO-1 Extra vent", 50000, "change_order"],
    ]);
    await assert.rejects(buildSov(q, reader, job), /not change/);
    await assert.rejects(getSov(q, other, job), /not on this shop/);
  });

  it("pay applications post, roll forward and print as G702/G703", async () => {
    const sov = await getSov(q, doug, job);
    const a1 = await createProgressBilling(q, doug, { projectId: job, periodTo: "2026-09-30", retainagePct: 10, lines: [{ sovId: sov[0].id, work: 632.5 }] });
    await assert.rejects(createProgressBilling(q, doug, { projectId: job, periodTo: "2026-10-31", lines: [{ sovId: sov[0].id, work: 700 }] }), /more than its scheduled/);
    await assert.rejects(createProgressBilling(q, doug, { projectId: job, periodTo: "2026-10-31", lines: [] }), /Enter the work/);
    await assert.rejects(createProgressBilling(q, reader, { projectId: job, periodTo: "2026-10-31", lines: [{ sovId: sov[1].id, work: 1 }] }), /not change/);
    const a2 = await createProgressBilling(q, doug, {
      projectId: job, periodTo: "2026-10-31", retainagePct: 10,
      lines: [{ sovId: sov[0].id, work: 632.5 }, { sovId: sov[1].id, work: 100, stored: 50 }],
    });
    const apps = await listPayApps(q, doug, job);
    assert.deepEqual(apps.map((a) => [a.applicationNo, a.amountCents, a.retainageCents]), [[1, 63250, 6325], [2, 78250, 7825]]);
    const d2 = await progressDocument(q, doug, a2);
    assert.equal(d2.template.format, "g702", "shop default is AIA");
    assert.equal(d2.g702.originalCents, 168666);
    assert.equal(d2.g702.changeOrderCents, 50000);
    assert.equal(d2.g702.completedStoredCents, 141500);
    assert.equal(d2.g702.retainageCents, 14150);
    assert.equal(d2.g702.previousCertificatesCents, 63250 - 6325);
    assert.equal(d2.g702.currentDueCents, 78250 - 7825, "line 8 = this application less its retainage");
    assert.deepEqual(d2.rows[0], { lineNo: 1, description: "Labor", scheduledCents: 126500, previousCents: 63250, workCents: 63250, storedCents: 0, totalCents: 126500, percent: 100, balanceCents: 0, retainageCents: 12650 });
    assert.equal(d2.rows[1].storedCents, 5000);
    const d1 = await progressDocument(q, doug, a1);
    assert.equal(d1.g702.previousCertificatesCents, 0);
    assert.equal(d1.rows[0].previousCents, 0);
    const inv = (await listInvoices(q, doug)).find((i) => i.id === a2);
    assert.equal(inv?.kind, "progress");
    await assert.rejects(buildSov(q, doug, job), /already has pay applications/);
    await addSovLine(q, doug, job, { description: "CO-3 Gutter", amount: 250, source: "change_order" });
    assert.equal((await getSov(q, doug, job)).length, 4);
    await assert.rejects(progressDocument(q, other, a2), /not found/);
  });

  it("per-customer templates", async () => {
    const t = await listTemplates(q, doug);
    assert.deepEqual(t.map((x) => x.format).sort(), ["detailed", "g702", "simple"]);
    const simple = t.find((x) => x.format === "simple")!;
    const cust = (await q<{ id: number }>(`select id from acct_customers where shop_id = 'doug' and name = 'Acme'`))[0].id;
    await setCustomerTemplate(q, doug, cust, simple.id);
    await assert.rejects(setCustomerTemplate(q, other, cust, null), /not found/);
    const sov = await getSov(q, doug, job);
    const a3 = await createProgressBilling(q, doug, { projectId: job, periodTo: "2026-11-30", lines: [{ sovId: sov[2].id, work: 100 }] });
    assert.equal((await progressDocument(q, doug, a3)).template.format, "simple");
    const mine = await saveTemplate(q, doug, { name: "Acme detailed", format: "detailed", footer: "Net 30", isDefault: true });
    assert.equal((await listTemplates(q, doug)).find((x) => x.isDefault)?.id, mine);
    await assert.rejects(saveTemplate(q, doug, { name: "Acme detailed", format: "simple" }), /already exists/);
    await assert.rejects(saveTemplate(q, reader, { name: "X", format: "simple" }), /not change/);
  });
});

describe("server functions", () => {
  it("every progress server function runs authMiddleware and the rights check", () => {
    const src = readFileSync(join(import.meta.dirname, "accounting-progress.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 8, `found ${fns.length}`);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /await (viewerFor|editorFor)\(context\.userId\)/, `${fn} needs the rights check`);
    }
  });
});
