import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { LINE_HOUR_COLUMNS } from "./line-hours-core.ts";
import { HOUR_LABOR_TYPES, laborLinkTypes, resolveDraftHourRates } from "./hour-labor-core.ts";
import { holdEstimateHourRates, readShopHourPricing, releaseEstimateHourRates } from "./hour-rates.ts";
import { PARTS_LABOR_PIECES, linePartsLabor, partsLaborOf, type HourRates } from "./parts-labor.ts";
import { computeTotals } from "./totals.ts";

const root = join(import.meta.dirname, "../..");

describe("hour type associations", () => {
  const costs = [101, 102, 103, 104, 105, 106, 107, 108];
  const items = HOUR_LABOR_TYPES.map((type, index) => ({
    id: index + 1,
    section: "Labor",
    unitCost: costs[index],
    active: true,
  }));
  const links = HOUR_LABOR_TYPES.map((type, index) => ({ code: type.code, tabItemId: index + 1 }));
  const estimating: HourRates = { eng: 9, shop: 8, field: 7 };

  it("keeps the eight hour columns in spreadsheet order", () => {
    assert.deepEqual(
      HOUR_LABOR_TYPES.map((type) => type.label),
      ["EN", "EN OT", "SH", "SU/DB", "SU/DB OT", "SB", "SB OT", "WIRE"],
    );
    assert.deepEqual(
      HOUR_LABOR_TYPES.map((type) => type.label),
      LINE_HOUR_COLUMNS.map((column) => column.header),
    );
    assert.deepEqual(
      HOUR_LABOR_TYPES.map((type) => type.rate),
      PARTS_LABOR_PIECES.map((piece) => piece.rate),
    );
    assert.deepEqual(
      HOUR_LABOR_TYPES.map((type) => type.missing),
      PARTS_LABOR_PIECES.map((piece) => piece.label),
    );
    assert.equal(HOUR_LABOR_TYPES.find((type) => type.code === "su_db")?.rate, "field");
  });

  it("prices each of the eight types from its linked labor line", () => {
    const resolved = resolveDraftHourRates({ links, items, estimating });
    HOUR_LABOR_TYPES.forEach((type, index) => {
      assert.equal(resolved.sources[type.code], "link", type.label);
      assert.equal(resolved.rates[type.rate], costs[index], type.label);
    });
    const priced = linePartsLabor(
      {
        qty: 2,
        unitCost: 10,
        engHours: 1,
        engOtHours: 1,
        shopHours: 1,
        suDbHours: 1,
        suDbOtHours: 1,
        sbHours: 1,
        sbOtHours: 1,
        shopWireHours: 1,
      },
      resolved.rates,
    );
    const labor = 2 * costs.reduce((sum, cost) => sum + cost, 0);
    assert.equal(priced.subtotal, 20);
    assert.equal(priced.laborDollars, labor);
    assert.equal(priced.total, 20 + labor);
    assert.deepEqual(priced.missing, []);
    const section = partsLaborOf(
      [
        { qty: 2, unitCost: 10, engHours: 1, shopHours: 0, suDbHours: 0 },
        { qty: 1, unitCost: 5, engHours: 0, shopHours: 3, sbHours: 4 },
      ],
      resolved.rates,
    );
    assert.equal(section.engDollars, 2 * 101);
    assert.equal(section.shopDollars, 3 * 103);
    assert.equal(section.laborDollars, 2 * 101 + 3 * 103 + 4 * 106);
    assert.equal(section.total, 25 + section.laborDollars);
  });

  it("keeps the imported estimating rate until EN, SH, or SU/DB is linked", () => {
    const open = resolveDraftHourRates({ links: [], items: [], estimating: { eng: 100, shop: 50, field: 25 } });
    assert.equal(open.sources.eng, "estimating");
    assert.equal(open.sources.shop, "estimating");
    assert.equal(open.sources.su_db, "estimating");
    assert.equal(open.sources.eng_ot, "none");
    assert.equal(open.sources.shop_wire, "none");
    const priced = linePartsLabor(
      { qty: 1, engHours: 2, engOtHours: 4, shopHours: 1, suDbHours: 1, sbHours: 3, shopWireHours: 2 },
      open.rates,
    );
    assert.equal(priced.engDollars, 200);
    assert.equal(priced.shopDollars, 50);
    assert.equal(priced.fieldDollars, 25);
    assert.equal(priced.laborDollars, 275);
    assert.deepEqual(priced.missing, ["EN OT", "SB", "WIRE"]);
  });

  it("follows a changed unit cost and drops a removed line instead of the estimating rate", () => {
    const first = resolveDraftHourRates({ links, items, estimating });
    const changed = resolveDraftHourRates({
      links,
      items: items.map((item) => (item.id === 1 ? { ...item, unitCost: 140 } : item)),
      estimating,
    });
    assert.equal(first.rates.eng, 101);
    assert.equal(changed.rates.eng, 140);
    assert.equal(changed.rates.shop, 103);
    const before = linePartsLabor({ qty: 2, engHours: 1.5 }, first.rates);
    const after = linePartsLabor({ qty: 2, engHours: 1.5 }, changed.rates);
    assert.equal(before.engDollars, 303);
    assert.equal(after.engDollars, 420);

    const removed = resolveDraftHourRates({
      links,
      items: items.filter((item) => item.id !== 1),
      estimating,
    });
    assert.equal(removed.sources.eng, "broken");
    assert.equal(removed.rates.eng, 0);
    assert.notEqual(removed.rates.eng, estimating.eng);
    const gone = linePartsLabor({ qty: 4, engHours: 2, shopHours: 1 }, removed.rates);
    assert.equal(gone.engDollars, 0);
    assert.equal(gone.shopDollars, 4 * 103);
    assert.deepEqual(gone.missing, ["Engineering"]);

    const inactive = resolveDraftHourRates({
      links: [{ code: "shop", tabItemId: 3 }],
      items: [{ id: 3, section: "Labor", unitCost: 103, active: false }],
      estimating,
    });
    assert.equal(inactive.sources.shop, "broken");
    assert.equal(inactive.rates.shop, 0);

    const moved = resolveDraftHourRates({
      links: [{ code: "su_db", tabItemId: 4 }],
      items: [{ id: 4, section: "Equipment", unitCost: 104, active: true }],
      estimating,
    });
    assert.equal(moved.sources.su_db, "broken");
    assert.equal(moved.rates.field, 0);

    const cleared = resolveDraftHourRates({
      links: links.filter((link) => link.code !== "eng"),
      items,
      estimating,
    });
    assert.equal(cleared.sources.eng, "estimating");
    assert.equal(cleared.rates.eng, 9);
  });

  it("leaves an hours-basis profit alone until a new hour type is linked", () => {
    const base = {
      overheadPct: 0.1,
      profitPct: 0.15,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "hours" as const,
    };
    const items = [{ id: 1, projectId: 1, section: "Material", partNumber: "PN", description: "Panel", qty: 2, unit: "ea", unitCost: 40, sortOrder: 1, engHours: 1, shopHours: 1, suDbHours: 0 }];
    const before = computeTotals({ ...base, hourRates: { eng: 100, shop: 50, field: 25 } }, items, []);
    const unlinked = computeTotals(
      { ...base, hourRates: { eng: 100, shop: 50, field: 25, engOt: 0, sb: 0, wire: 0 } },
      items,
      [],
    );
    assert.equal(unlinked.profit, before.profit);
    assert.equal(unlinked.overhead, before.overhead);
    assert.equal(unlinked.tax, before.tax);
    const linked = computeTotals(
      { ...base, hourRates: { eng: 100, shop: 50, field: 25, engOt: 30 } },
      [{ ...items[0], engOtHours: 2 }],
      [],
    );
    assert.equal(linked.profit, before.profit + 2 * 2 * 30 * 1.15);
  });
});

describe("lists screen", () => {
  it("puts the eight associations on Lists / Labor and leaves Estimate settings and the proposal alone", () => {
    const lists = readFileSync(join(root, "src/routes/lists.tsx"), "utf8");
    const panel = readFileSync(join(root, "src/components/hour-labor-links.tsx"), "utf8");
    const settings = readFileSync(join(root, "src/routes/print-options.tsx"), "utf8");
    const proposal = readFileSync(join(root, "src/components/proposal-doc.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/hour-labor.ts"), "utf8");
    assert.match(lists, /HourLaborLinks/);
    assert.match(lists, /tab === "Labor"/);
    assert.ok(lists.indexOf('data-help="lists-rows"') < lists.indexOf("<HourLaborLinks"), "Hour rates sit under the item list");
    assert.match(lists, /data-testid="lists-add"/);
    assert.match(lists, /formOpen \?/);
    assert.match(panel, /data-testid="hour-labor-links"/);
    assert.match(panel, /data-testid=\{`hour-labor-\$\{link\.code\}`\}/);
    assert.match(panel, /\{link\.label\}/);
    assert.match(panel, /MutationStatus/);
    assert.match(panel, /Not linked/);
    assert.equal(HOUR_LABOR_TYPES.length, 8);
    assert.equal(laborLinkTypes().length, 10);
    assert.equal(laborLinkTypes().some((type) => type.label === "Inhouse management"), true);
    assert.equal(laborLinkTypes().some((type) => type.label === "Field management"), true);
    assert.match(panel, /Inhouse management/);
    assert.match(panel, /Field hours stay on SU\/DB/);
    assert.doesNotMatch(settings, /HourLaborLinks|hour-labor-links|Hour types/);
    assert.doesNotMatch(proposal, /Parts & labor|partsLabor|hour-labor/);
    assert.match(server, /listHourLaborLinks[\s\S]*authMiddleware/);
    assert.match(server, /setHourLaborLink[\s\S]*authMiddleware/);
    assert.match(server, /assertCanEditEstimateSetup/);
    assert.match(server, /estimateSetupShop/);
    assert.match(server, /section !== "Labor"/);
    assert.doesNotMatch(`${lists}\n${panel}\n${server}`, /BOSS/);
  });
});

describe("hour labor migration", () => {
  it("is 0201, leaves the reserved numbers unused, and does not rewrite projects", () => {
    const names = readdirSync(join(root, "migrations")).filter((name) => name.endsWith(".sql"));
    assert.equal(names.includes("0201_hour_labor_links.sql"), true);
    assert.equal(names.includes("0200_profit_basis.sql"), true);
    assert.equal(names.filter((name) => name.startsWith("0156")).length, 0);
    assert.equal(names.filter((name) => name.startsWith("0178")).length, 0);
    const sql = readFileSync(join(root, "migrations/0201_hour_labor_links.sql"), "utf8");
    const code = sql.replace(/--.*$/gm, "");
    assert.match(sql, /create table if not exists hour_labor_links/);
    assert.match(sql, /create table if not exists estimate_hour_rates/);
    assert.doesNotMatch(code, /update\s+projects/i);
    assert.doesNotMatch(code, /bid_state/);
    assert.doesNotMatch(code, /disable\s+trigger/i);
    assert.doesNotMatch(code, /drop\s+trigger/i);
  });

  it("applies on a 0200 database and does not reprice a published or accepted estimate", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    const prior = names.filter((name) => name < "0201");
    const file = names.find((name) => name.startsWith("0201_"));
    assert.ok(file);
    assert.ok(prior.some((name) => name.startsWith("0200_")));
    const q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    try {
      for (const name of prior) await db.exec(readFileSync(join(dir, name), "utf8"));
      const shop = "hour-links";
      const other = "other-shop";
      const inserted = async (number: string, state: "draft" | "published" | "accepted") => {
        const row = (
          await db.query<{ id: number }>(
            `insert into projects (
               user_id, year, seq, number, name, client, description, status, overhead_pct, profit_pct, tax_pct
             ) values ($1, 2026, 1, $2, 'Panel skid', 'Sample Co', 'Scope', 'estimate', 0.1, 0.15, 0.0825)
             returning id`,
            [shop, number],
          )
        ).rows[0];
        assert.ok(row);
        await db.query(
          `insert into line_items (
             user_id, project_id, section, description, qty, unit, unit_cost, eng_hours, shop_hours, su_db_hours
           ) values ($1, $2, 'Material', 'Gear', 2, 'ea', 40, 1, 1, 1)`,
          [shop, row.id],
        );
        if (state !== "draft") {
          await db.query(`update projects set bid_state = $2 where id = $1`, [row.id, state]);
        }
        return row.id;
      };
      const draftId = await inserted("E-DRAFT", "draft");
      const publishedId = await inserted("E-PUB", "published");
      const acceptedId = await inserted("E-ACC", "accepted");
      await db.query(
        `insert into estimating_rates (shop_id, label, kind, value, effective_date, sort_order)
         values ($1, 'Engineering', 'rate', 30, '2026-01-01', 1),
                ($1, 'Shop', 'rate', 20, '2026-01-01', 2),
                ($1, 'Field', 'rate', 10, '2026-01-01', 3)`,
        [shop],
      );
      const before = (
        await db.query<{ id: number; bid_state: string; profit_pct: number; name: string }>(
          `select id, bid_state, profit_pct, name from projects where user_id = $1 order by id`,
          [shop],
        )
      ).rows;
      await db.exec(readFileSync(join(dir, file), "utf8"));
      await db.exec(readFileSync(join(dir, file), "utf8"));
      const after = (
        await db.query<{ id: number; bid_state: string; profit_pct: number; name: string }>(
          `select id, bid_state, profit_pct, name from projects where user_id = $1 order by id`,
          [shop],
        )
      ).rows;
      assert.deepEqual(after, before);
      const links = await q<{ n: number }>(`select count(*)::int as n from hour_labor_links`);
      const held = await q<{ n: number }>(`select count(*)::int as n from estimate_hour_rates`);
      assert.equal(Number(links[0]?.n), 0);
      assert.equal(Number(held[0]?.n), 0);
      await assert.rejects(
        db.query(`update projects set name = 'Renamed' where id = $1`, [publishedId]),
        /This revision was submitted/,
      );
      await assert.rejects(
        db.query(`update projects set profit_pct = 0.4 where id = $1`, [acceptedId]),
        /This estimate was accepted/,
      );

      const labor: number[] = [];
      for (const [index, type] of HOUR_LABOR_TYPES.entries()) {
        const row = (
          await db.query<{ id: number }>(
            `insert into tab_items (user_id, section, code, name, description, uom, unit_cost, sort_order)
             values ($1, 'Labor', $2, $3, $3, 'hr', $4, $5) returning id`,
            [shop, `L-${type.code}`, type.label, 100 + index, index + 1],
          )
        ).rows[0];
        assert.ok(row);
        labor.push(Number(row.id));
        await db.query(
          `insert into hour_labor_links (shop_id, hour_code, tab_item_id) values ($1, $2, $3)`,
          [shop, type.code, row.id],
        );
      }
      await db.query(
        `insert into tab_items (user_id, section, code, name, description, uom, unit_cost)
         values ($1, 'Labor', 'L-OTHER', 'Other shop', 'Other shop', 'hr', 999)`,
        [other],
      );

      const draft = await readShopHourPricing(q, shop, { projectId: draftId, bidState: "draft" });
      HOUR_LABOR_TYPES.forEach((type, index) => {
        assert.equal(draft.rates[type.rate], 100 + index, type.label);
      });
      const foreign = await readShopHourPricing(q, other, { bidState: "draft" });
      assert.equal(foreign.rates.eng, 0);
      assert.equal(foreign.rates.shop, 0);
      assert.equal(foreign.rates.field, 0);

      const published = await readShopHourPricing(q, shop, { projectId: publishedId, bidState: "published" });
      const accepted = await readShopHourPricing(q, shop, { projectId: acceptedId, bidState: "accepted" });
      assert.equal(published.rates.eng, 30);
      assert.equal(published.rates.shop, 20);
      assert.equal(published.rates.field, 10);
      assert.equal(published.rates.engOt ?? 0, 0);
      assert.equal(accepted.rates.eng, 30);
      assert.equal(accepted.rates.wire ?? 0, 0);

      await db.query(`update tab_items set unit_cost = 175 where id = $1`, [labor[0]]);
      const changed = await readShopHourPricing(q, shop, { projectId: draftId, bidState: "draft" });
      assert.equal(changed.rates.eng, 175);
      const publishedStill = await readShopHourPricing(q, shop, { projectId: publishedId, bidState: "published" });
      assert.equal(publishedStill.rates.eng, 30);

      await db.query(`delete from tab_items where id = $1`, [labor[2]]);
      const removed = await readShopHourPricing(q, shop, { projectId: draftId, bidState: "draft" });
      assert.equal(removed.rates.shop, 0);
      assert.notEqual(removed.rates.shop, 20);

      await holdEstimateHourRates(q, draftId, changed.rates, "replace");
      await db.query(`update tab_items set unit_cost = 210 where id = $1`, [labor[0]]);
      const frozenDraft = await readShopHourPricing(q, shop, { projectId: draftId, bidState: "published" });
      assert.equal(frozenDraft.rates.eng, 175);
      const liveAgain = await readShopHourPricing(q, shop, { projectId: draftId, bidState: "draft" });
      assert.equal(liveAgain.rates.eng, 210);
      await releaseEstimateHourRates(q, draftId);
      const released = await q<{ n: number }>(
        `select count(*)::int as n from estimate_hour_rates where project_id = $1`,
        [draftId],
      );
      assert.equal(Number(released[0]?.n), 0);

      await holdEstimateHourRates(q, publishedId, published.rates, "fill");
      await db.query(`update hour_labor_links set tab_item_id = $2 where shop_id = $1 and hour_code = 'eng'`, [
        shop,
        labor[1],
      ]);
      const filled = await readShopHourPricing(q, shop, { projectId: publishedId, bidState: "published" });
      assert.equal(filled.rates.eng, 30);
      const stored = await q<{ n: number }>(
        `select count(*)::int as n from estimate_hour_rates where project_id = $1`,
        [publishedId],
      );
      assert.equal(Number(stored[0]?.n), 8);
    } finally {
      await db.close();
    }
  });
});
