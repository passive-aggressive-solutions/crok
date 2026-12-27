/**
 * Hourly rates for the eight part-hour columns.
 * A draft uses the labor line linked on Lists / Labor. EN, SH, and SU/DB
 * keep the imported estimating rate until that link exists. A submitted or
 * accepted estimate uses the rates stored for it, and ignores later links
 * and unit-cost edits. Adjustments still come from the hour types.
 * Neither table is created here.
 */
import type { Query } from "./accounting-core.ts";
import { cachedTableExists } from "./schema-probe.ts";
import {
  blankHourRates,
  hourRateVector,
  hourRatesAreFrozen,
  resolveDraftHourRates,
  resolveManagementRates,
} from "./hour-labor-core.ts";
import { ZERO_MANAGEMENT_RATES, type ManagementRates } from "./management-core.ts";
import {
  ZERO_HOUR_ADJUSTMENTS,
  ZERO_HOUR_RATES,
  hourRatesFromRows,
  type HourAdjustments,
  type HourRates,
} from "./parts-labor.ts";

export type ShopHourPricing = {
  rates: HourRates;
  adjustments: HourAdjustments;
  management: ManagementRates;
};
export type HourPricingScope = { projectId?: number; bidState?: string | null };

const ADJUST_KEY: Record<string, keyof HourAdjustments> = {
  eng: "eng",
  eng_ot: "engOt",
  shop: "shop",
  su_db: "field",
  su_db_ot: "suDbOt",
  sb: "sb",
  sb_ot: "sbOt",
  shop_wire: "wire",
};

const CODE_RATE: Record<string, keyof HourRates> = {
  eng: "eng",
  eng_ot: "engOt",
  shop: "shop",
  su_db: "field",
  su_db_ot: "suDbOt",
  sb: "sb",
  sb_ot: "sbOt",
  shop_wire: "wire",
};

async function estimatingRates(q: Query, shopId: string): Promise<HourRates> {
  const rows = await q<{ label: string; kind: string; value: string; effective_date: string | null; sort_order: number }>(
    `select label, kind, value::text as value, effective_date::text as effective_date, sort_order
       from estimating_rates where shop_id = $1`,
    [shopId],
  );
  return hourRatesFromRows(
    rows.map((row) => ({
      label: row.label,
      kind: row.kind,
      value: Number(row.value),
      effectiveDate: row.effective_date,
      sortOrder: Number(row.sort_order) || 0,
    })),
  );
}

function heldNumber(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function heldRates(q: Query, projectId: number): Promise<{ rates: HourRates; management: ManagementRates } | null> {
  const rows = await q<{ hour_code: string; rate: string }>(
    `select hour_code, rate::text as rate from estimate_hour_rates where project_id = $1`,
    [projectId],
  );
  if (!rows.length) return null;
  const rates = blankHourRates();
  const management: ManagementRates = { ...ZERO_MANAGEMENT_RATES };
  for (const row of rows) {
    if (row.hour_code === "inhouse_mgmt") {
      management.inhouse = heldNumber(row.rate);
      continue;
    }
    if (row.hour_code === "field_mgmt") {
      management.field = heldNumber(row.rate);
      continue;
    }
    const key = CODE_RATE[row.hour_code];
    if (!key) continue;
    rates[key] = heldNumber(row.rate);
  }
  return { rates, management };
}

export async function readShopHourPricing(
  q: Query,
  shopId: string,
  scope: HourPricingScope = {},
): Promise<ShopHourPricing> {
  const adjustments: HourAdjustments = { ...ZERO_HOUR_ADJUSTMENTS };
  const none: ManagementRates = { ...ZERO_MANAGEMENT_RATES };
  if (!shopId.trim()) return { rates: { ...ZERO_HOUR_RATES }, adjustments, management: none };
  const [estimatingOn, hoursOn, linksOn, heldOn, itemsOn] = await Promise.all([
    cachedTableExists(q, "estimating_rates"),
    cachedTableExists(q, "hour_types"),
    cachedTableExists(q, "hour_labor_links"),
    cachedTableExists(q, "estimate_hour_rates"),
    cachedTableExists(q, "tab_items"),
  ]);
  let estimating: HourRates = { ...ZERO_HOUR_RATES };
  if (estimatingOn) estimating = await estimatingRates(q, shopId);

  const projectId = Number(scope.projectId);
  const frozen = hourRatesAreFrozen(scope.bidState);
  // A draft with links resolves those links below. The imported sheet is only
  // the unlinked EN, SH, and SU/DB values inside that resolver. A submitted
  // or accepted estimate with stored rates uses those rows. One with no
  // stored rates keeps the imported sheet, so a revision that was already
  // submitted is not repriced when a link appears later. createRevision
  // sets the row back to draft and drops the stored rates before the next read.
  let rates: HourRates = { ...estimating };
  let management: ManagementRates = { ...none };
  if (frozen && heldOn && projectId > 0) {
    const held = await heldRates(q, projectId);
    if (held) {
      rates = held.rates;
      // A hold written before management codes existed has no rows for them.
      // Those rates stay $0. The live Lists links are not borrowed.
      management = held.management;
    }
  } else if (!frozen && linksOn && itemsOn) {
    const links = await q<{ hour_code: string; tab_item_id: number | null }>(
      `select hour_code, tab_item_id from hour_labor_links where shop_id = $1`,
      [shopId],
    );
    const items = await q<{ id: number; section: string; unit_cost: number; active: boolean }>(
      `select id, section, unit_cost, active
         from tab_items
        where user_id = $1
          and (
            section = 'Labor'
            or id in (select tab_item_id from hour_labor_links where shop_id = $1 and tab_item_id is not null)
          )`,
      [shopId],
    );
    const linkRows = links.map((row) => ({
      code: row.hour_code,
      tabItemId: row.tab_item_id == null ? null : Number(row.tab_item_id),
    }));
    const itemRows = items.map((row) => ({
      id: Number(row.id),
      section: row.section,
      unitCost: Number(row.unit_cost),
      active: row.active !== false,
    }));
    rates = resolveDraftHourRates({ links: linkRows, items: itemRows, estimating }).rates;
    management = resolveManagementRates({ links: linkRows, items: itemRows }).rates;
  }

  if (hoursOn) {
    const rows = await q<{ code: string; adjustment_pct: number }>(
      `select code, adjustment_pct from hour_types where company_id = $1`,
      [shopId],
    );
    for (const row of rows) {
      const key = ADJUST_KEY[String(row.code ?? "").trim().toLowerCase()];
      if (!key) continue;
      const pct = Number(row.adjustment_pct);
      adjustments[key] = Number.isFinite(pct) ? pct : 0;
    }
  }
  return { rates, adjustments, management };
}

/** Remember the rates an estimate is using. "fill" keeps a snapshot already stored. */
export async function holdEstimateHourRates(
  q: Query,
  projectId: number,
  rates: HourRates,
  mode: "replace" | "fill",
  management?: ManagementRates,
): Promise<void> {
  if (!(projectId > 0)) return;
  if (!(await cachedTableExists(q, "estimate_hour_rates"))) return;
  if (mode === "fill") {
    const existing = await q<{ n: number }>(
      `select count(*)::int as n from estimate_hour_rates where project_id = $1`,
      [projectId],
    );
    if (Number(existing[0]?.n) > 0) return;
  }
  const rows: { code: string; rate: number }[] = [...hourRateVector(rates)];
  if (management) {
    rows.push(
      { code: "inhouse_mgmt", rate: heldNumber(String(management.inhouse)) },
      { code: "field_mgmt", rate: heldNumber(String(management.field)) },
    );
  }
  for (const row of rows) {
    await q(
      `insert into estimate_hour_rates (project_id, hour_code, rate)
       values ($1, $2, $3)
       on conflict (project_id, hour_code) do update set rate = excluded.rate`,
      [projectId, row.code, row.rate],
    );
  }
}

/** Drop a stored snapshot so an estimate opened again prices from the live links. */
export async function releaseEstimateHourRates(q: Query, projectId: number): Promise<void> {
  if (!(projectId > 0)) return;
  if (!(await cachedTableExists(q, "estimate_hour_rates"))) return;
  await q(`delete from estimate_hour_rates where project_id = $1`, [projectId]);
}
