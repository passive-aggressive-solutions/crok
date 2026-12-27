/**
 * A new draft revision prices hours from the live Lists links.
 * The proposal published from that draft keeps those rates and the line hours.
 * An older snapshot, and a revision already published, do not follow later links.
 * Synthetic shop only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { copyAcceptedEstimate } from "./accepted-estimate-lock.ts";
import { HOUR_LABOR_TYPES, fullHourRates } from "./hour-labor-core.ts";
import { holdEstimateHourRates, readShopHourPricing, releaseEstimateHourRates } from "./hour-rates.ts";
import { snapshotBaselineDrift } from "./math-invariants.ts";
import { linePartsLabor } from "./parts-labor.ts";
import { parseRevisionSnapshot, proposalFromSnapshot, revisionSnapshotOf } from "./revision-proposal-core.ts";
import { computeTotals } from "./totals.ts";
import type { HourRates } from "./parts-labor.ts";
import type { Job, LineItem } from "./types.ts";

const root = join(import.meta.dirname, "../..");
const shop = "harbor-pine";
const viewer = "viewer-seat";

function line(partial: Partial<LineItem> = {}): LineItem {
  return {
    id: 1,
    projectId: 1,
    section: "Material",
    partNumber: "PN-1",
    description: "Gear",
    qty: 2,
    unit: "ea",
    unitCost: 40,
    sortOrder: 0,
    engHours: 1,
    engOtHours: 1,
    shopHours: 1,
    suDbHours: 1,
    suDbOtHours: 1,
    sbHours: 1,
    sbOtHours: 1,
    shopWireHours: 1,
    ...partial,
  };
}

function sampleJob(hourRates: HourRates, items: LineItem[] = [line()]): Job {
  const job: Job = {
    id: 1,
    isTest: true,
    year: 2026,
    seq: 1,
    number: "E-HOUR-1",
    name: "Panel skid",
    client: "Sample Co",
    description: "Scope",
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
    taxExempt: true,
    businessPct: 0,
    businessTabs: [],
    laborBasis: "hours",
    hourRates,
    printShowParts: true,
    printShowNotes: true,
    printShowSigs: true,
    printValidDays: 30,
    termsId: null,
    printLogoId: null,
    createdAt: "2026-04-01T12:00:00.000Z",
    status: "estimate",
    jobStart: null,
    jobFinish: null,
    pmOwner: "",
    pmNotes: "",
    items,
    changes: [],
    schedule: [],
    attachments: [],
    totals: {
      direct: 0,
      business: 0,
      overhead: 0,
      profit: 0,
      tax: 0,
      baseline: 0,
      changes: 0,
      revised: 0,
      byGroup: {},
      partsLabor: 0,
    },
  };
  job.totals = computeTotals(job, job.items, []);
  return job;
}

describe("revision hour rates", () => {
  it("prices a new draft from the live links and prints a published revision from its snapshot", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    const { readdirSync } = await import("node:fs");
    const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    try {
      for (const name of names) await db.exec(readFileSync(join(dir, name), "utf8"));
      await db.query(
        `insert into estimating_rates (shop_id, label, kind, value, effective_date, sort_order)
         values ($1, 'Engineering', 'rate', 30, '2026-01-01', 1),
                ($1, 'Shop', 'rate', 20, '2026-01-01', 2),
                ($1, 'Field', 'rate', 10, '2026-01-01', 3),
                ($2, 'Engineering', 'rate', 9, '2026-01-01', 1)`,
        [shop, viewer],
      );

      const labor: number[] = [];
      for (const [index, type] of HOUR_LABOR_TYPES.entries()) {
        const row = (
          await db.query<{ id: number }>(
            `insert into tab_items (user_id, section, code, name, description, uom, unit_cost, sort_order)
             values ($1, 'Labor', $2, $3, $3, 'hr', $4, $5) returning id`,
            [shop, `L-${type.code}`, type.label, 110 + index, index + 1],
          )
        ).rows[0];
        assert.ok(row);
        labor.push(Number(row.id));
        await db.query(
          `insert into hour_labor_links (shop_id, hour_code, tab_item_id) values ($1, $2, $3)`,
          [shop, type.code, row.id],
        );
      }

      const project = (
        await db.query<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status, overhead_pct, profit_pct, tax_pct, tax_exempt
           ) values ($1, 2026, 1, 'E-HOUR-1', 'Panel skid', 'Sample Co', 'Scope', 'estimate', 0, 0, 0, true)
           returning id`,
          [shop],
        )
      ).rows[0];
      assert.ok(project);
      const projectId = Number(project.id);
      await db.query(
        `insert into line_items (
           user_id, project_id, section, description, qty, unit, unit_cost,
           eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours
         ) values ($1, $2, 'Material', 'Gear', 2, 'ea', 40, 1, 1, 1, 1, 1, 1, 1, 1)`,
        [shop, projectId],
      );

      const at = (base: number) => HOUR_LABOR_TYPES.map((_, index) => base + index);
      const expectRates = (rates: HourRates, base: number) => {
        HOUR_LABOR_TYPES.forEach((type, index) => {
          assert.equal(rates[type.rate], base + index, type.label);
        });
      };
      const setCosts = async (base: number) => {
        for (const [index, id] of labor.entries()) {
          await db.query(`update tab_items set unit_cost = $2 where id = $1 and user_id = $3`, [id, base + index, shop]);
        }
      };

      const draftA = await readShopHourPricing(q, shop, { projectId, bidState: "draft" });
      expectRates(draftA.rates, 110);
      assert.notEqual(draftA.rates.eng, 30);
      assert.notEqual(draftA.rates.shop, 20);
      assert.notEqual(draftA.rates.field, 10);
      const pricedA = linePartsLabor(line(), draftA.rates);
      assert.equal(pricedA.laborDollars, 2 * at(110).reduce((sum, rate) => sum + rate, 0));
      assert.equal(pricedA.subtotal, 80);

      const otherShop = await readShopHourPricing(q, viewer, { bidState: "draft" });
      assert.equal(otherShop.rates.eng, 9);
      assert.notEqual(otherShop.rates.eng, draftA.rates.eng);

      const opened = sampleJob(draftA.rates);
      const snapA = parseRevisionSnapshot(JSON.stringify(revisionSnapshotOf(opened)));
      assert.ok(snapA?.hourRates);
      expectRates(snapA.hourRates, 110);
      assert.equal(snapA.items[0]?.engHours, 1);
      assert.equal(snapA.items[0]?.shopWireHours, 1);
      assert.equal(snapA.items[0]?.unitCost, 40);
      await holdEstimateHourRates(q, projectId, fullHourRates(snapA.hourRates), "replace");
      await db.query(`update projects set bid_state = 'published' where id = $1`, [projectId]);

      await setCosts(210);
      const publishedAtA = await readShopHourPricing(q, shop, { projectId, bidState: "published" });
      expectRates(publishedAtA.rates, 110);
      assert.notEqual(publishedAtA.rates.eng, 210);
      assert.notEqual(publishedAtA.rates.eng, 30);

      await assert.rejects(
        db.query(`update projects set name = 'Renamed' where id = $1`, [projectId]),
        /This revision was submitted/,
      );
      const reopened = await q<{ id: number }>(
        `update projects set bid_state = 'draft'
          where id = $1 and user_id = $2 and bid_state = 'published'
          returning id`,
        [projectId, shop],
      );
      assert.equal(reopened.length, 1);
      await releaseEstimateHourRates(q, projectId);
      const draftB = await readShopHourPricing(q, shop, { projectId, bidState: "draft" });
      expectRates(draftB.rates, 210);
      assert.notEqual(draftB.rates.eng, 110);
      assert.notEqual(draftB.rates.eng, 30);
      const laborB = linePartsLabor(line(), draftB.rates);
      const totalsB = computeTotals(sampleJob(draftB.rates), [line()], []);
      assert.equal(laborB.engDollars, 2 * 210);
      assert.equal(totalsB.profit, laborB.laborDollars);
      assert.equal(totalsB.partsLabor, 80 + laborB.laborDollars);
      assert.equal(totalsB.baseline, totalsB.profit + 80);

      const snapB = parseRevisionSnapshot(JSON.stringify(revisionSnapshotOf(sampleJob(draftB.rates))));
      assert.ok(snapB?.hourRates);
      expectRates(snapB.hourRates, 210);
      assert.equal(snapB.items[0]?.engHours, 1);
      assert.equal(snapB.items[0]?.engOtHours, 1);
      assert.equal(snapB.items[0]?.shopHours, 1);
      assert.equal(snapB.items[0]?.suDbHours, 1);
      assert.equal(snapB.items[0]?.suDbOtHours, 1);
      assert.equal(snapB.items[0]?.sbHours, 1);
      assert.equal(snapB.items[0]?.sbOtHours, 1);
      assert.equal(snapB.items[0]?.shopWireHours, 1);
      assert.equal(snapshotBaselineDrift(snapB, totalsB.baseline), null);
      await holdEstimateHourRates(q, projectId, fullHourRates(snapB.hourRates), "replace");
      const held = await q<{ hour_code: string; rate: number }>(
        `select hour_code, rate from estimate_hour_rates where project_id = $1 order by hour_code`,
        [projectId],
      );
      assert.equal(held.length, 8);
      for (const type of HOUR_LABOR_TYPES) {
        const row = held.find((item) => item.hour_code === type.code);
        assert.equal(Number(row?.rate), snapB.hourRates[type.rate], type.code);
      }
      await db.query(`update projects set bid_state = 'published' where id = $1 and bid_state = 'draft'`, [projectId]);

      const printed = proposalFromSnapshot(sampleJob(draftA.rates), snapB);
      expectRates(printed.hourRates ?? fullHourRates(null), 210);
      assert.equal(printed.items[0]?.engHours, 1);
      assert.equal(printed.items[0]?.shopWireHours, 1);
      assert.equal(printed.totals.baseline, totalsB.baseline);
      assert.equal(printed.totals.partsLabor, totalsB.partsLabor);
      assert.equal(printed.totals.profit, laborB.laborDollars);

      await setCosts(310);
      const stillPublished = await readShopHourPricing(q, shop, { projectId, bidState: "published" });
      expectRates(stillPublished.rates, 210);
      const openDraft = (
        await db.query<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status, overhead_pct, profit_pct, tax_pct, tax_exempt
           ) values ($1, 2026, 2, 'E-HOUR-2', 'Panel skid', 'Sample Co', 'Scope', 'estimate', 0, 0, 0, true)
           returning id`,
          [shop],
        )
      ).rows[0];
      assert.ok(openDraft);
      const draftC = await readShopHourPricing(q, shop, { projectId: Number(openDraft.id), bidState: "draft" });
      expectRates(draftC.rates, 310);
      assert.notEqual(draftC.rates.eng, 210);
      assert.notEqual(draftC.rates.eng, 30);

      const liveAtC = sampleJob(draftC.rates, [line({ engHours: 9, shopHours: 8, shopWireHours: 7 })]);
      const viewed = proposalFromSnapshot(liveAtC, snapB);
      expectRates(viewed.hourRates ?? fullHourRates(null), 210);
      assert.equal(viewed.items[0]?.engHours, 1);
      assert.equal(viewed.items[0]?.shopHours, 1);
      assert.equal(viewed.items[0]?.shopWireHours, 1);
      assert.notEqual(viewed.items[0]?.engHours, liveAtC.items[0]?.engHours);
      assert.equal(viewed.totals.baseline, totalsB.baseline);
      assert.notEqual(viewed.totals.baseline, liveAtC.totals.baseline);

      const again = await q<{ id: number }>(
        `update projects set bid_state = 'draft'
          where id = $1 and user_id = $2 and bid_state = 'published'
          returning id`,
        [projectId, shop],
      );
      assert.equal(again.length, 1);
      await releaseEstimateHourRates(q, projectId);
      const reopenedAtC = await readShopHourPricing(q, shop, { projectId, bidState: "draft" });
      expectRates(reopenedAtC.rates, 310);

      const older = parseRevisionSnapshot(JSON.stringify({
        items: [{ section: "Material", partNumber: "PN-1", description: "Gear", qty: 2, unit: "ea", unitCost: 40 }],
        overheadPct: 0,
        profitPct: 0,
        taxPct: 0,
        taxExempt: true,
        businessPct: 0,
        businessTabs: [],
        printShowParts: true,
        printShowNotes: true,
        printShowSigs: true,
        printValidDays: 30,
        termsId: null,
      }));
      assert.ok(older);
      assert.equal(older.hourRates, undefined);
      assert.equal(older.items[0]?.engHours, undefined);
      assert.equal(older.items[0]?.shopWireHours, undefined);
      const legacy = proposalFromSnapshot(liveAtC, older);
      assert.equal(legacy.items[0]?.engHours, 0);
      assert.equal(legacy.items[0]?.shopHours, 0);
      assert.equal(legacy.items[0]?.shopWireHours, 0);
      assert.equal(legacy.hourRates?.eng, 0);
      assert.equal(legacy.hourRates?.wire, 0);
      assert.equal(legacy.items[0]?.unitCost, 40);
      assert.equal(legacy.totals.partsLabor, 80);
      assert.equal(legacy.totals.baseline, 80);
      assert.notEqual(legacy.totals.baseline, liveAtC.totals.baseline);
      const olderMoney = {
        items: [{ section: "Material", qty: 2, unitCost: 40 }],
        overheadPct: 0,
        profitPct: 0,
        taxPct: 0,
        taxExempt: true,
        businessPct: 0,
        businessTabs: [] as string[],
      };
      assert.equal(snapshotBaselineDrift(olderMoney, 80), null);
      assert.notEqual(snapshotBaselineDrift(olderMoney, totalsB.baseline), null);

      const accepted = (
        await db.query<{ id: number }>(
          `insert into projects (
             user_id, year, seq, number, name, client, description, status, overhead_pct, profit_pct, tax_pct
           ) values ($1, 2026, 3, 'E-ACC-1', 'Panel skid', 'Sample Co', 'Scope', 'estimate', 0, 0, 0)
           returning id`,
          [shop],
        )
      ).rows[0];
      assert.ok(accepted);
      await db.query(
        `insert into line_items (
           user_id, project_id, section, description, qty, unit, unit_cost, eng_hours, shop_hours
         ) values ($1, $2, 'Material', 'Gear', 2, 'ea', 40, 1.5, 0.25)`,
        [shop, accepted.id],
      );
      await db.query(`update projects set bid_state = 'published' where id = $1`, [accepted.id]);
      await db.query(`update projects set bid_state = 'accepted' where id = $1`, [accepted.id]);
      await holdEstimateHourRates(q, Number(accepted.id), fullHourRates(draftA.rates), "replace");
      const copied = await copyAcceptedEstimate(q, {
        sourceId: Number(accepted.id),
        year: 2026,
        seq: 4,
        number: "E-REV-1",
        actorUserId: "ada",
      });
      assert.ok(copied);
      const copiedLine = (
        await db.query<{ unit_cost: number; eng_hours: number; shop_hours: number }>(
          `select unit_cost, eng_hours, shop_hours from line_items where project_id = $1`,
          [copied.id],
        )
      ).rows[0];
      assert.ok(copiedLine);
      assert.equal(Number(copiedLine.unit_cost), 40);
      assert.equal(Number(copiedLine.eng_hours), 1.5);
      assert.equal(Number(copiedLine.shop_hours), 0.25);
      const copiedState = (
        await db.query<{ bid_state: string }>(`select bid_state from projects where id = $1`, [copied.id])
      ).rows[0];
      assert.equal(copiedState?.bid_state, "draft");
      const copiedRates = await readShopHourPricing(q, shop, { projectId: copied.id, bidState: "draft" });
      expectRates(copiedRates.rates, 310);
      assert.notEqual(copiedRates.rates.eng, draftA.rates.eng);
      const acceptedRates = await readShopHourPricing(q, shop, { projectId: Number(accepted.id), bidState: "accepted" });
      expectRates(acceptedRates.rates, 110);
      const heldOnCopy = await q<{ n: number }>(
        `select count(*)::int as n from estimate_hour_rates where project_id = $1`,
        [copied.id],
      );
      assert.equal(Number(heldOnCopy[0]?.n), 0);
      const sourceLine = (
        await db.query<{ unit_cost: number; bid_state: string }>(
          `select li.unit_cost, p.bid_state
             from line_items li join projects p on p.id = li.project_id
            where p.id = $1`,
          [accepted.id],
        )
      ).rows[0];
      assert.equal(Number(sourceLine?.unit_cost), 40);
      assert.equal(sourceLine?.bid_state, "accepted");
    } finally {
      await db.close();
    }
  });

  it("reads rates with the project shop and publishes the snapshot's eight rates", () => {
    const jobs = readFileSync(join(root, "src/lib/jobs.ts"), "utf8");
    const load = jobs.slice(jobs.indexOf("async function loadJob"), jobs.indexOf("async function clientNameMap"));
    assert.match(load, /const rateShop = String\(p\.user_id/);
    assert.match(load, /readShopHourPricing\([\s\S]*rateShop/);
    assert.doesNotMatch(load, /readShopHourPricing\([\s\S]*actorUserId/);

    const revisions = readFileSync(join(root, "src/lib/revisions.ts"), "utf8");
    const publish = revisions.slice(revisions.indexOf("export const publishRevision"), revisions.indexOf("async function runAccept"));
    assert.match(publish, /fullHourRates\(snapBody\.hourRates\)/);
    assert.doesNotMatch(publish, /eng: 0, shop: 0, field: 0/);
    const created = revisions.slice(revisions.indexOf("export const createRevision"), revisions.indexOf("export const readRevisionProposal"));
    const returning = created.indexOf("returning id");
    const release = created.indexOf("releaseEstimateHourRates");
    const reload = created.indexOf("getJob({ data: { ref: job.number } })");
    assert.ok(returning > 0 && release > returning && reload > release);
    assert.match(created, /This revision is still submitted/);
  });
});
