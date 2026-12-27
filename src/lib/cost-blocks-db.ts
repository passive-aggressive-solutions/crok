/**
 * Stored Project costs and Field costs.
 * A draft prices hours from the live Labor list. A submitted, accepted, or
 * won estimate keeps the rate written onto the row.
 * A draft auto row recomputes from section line hours. Freeze writes those
 * hours. A published, accepted, won, or job copy keeps them.
 * Neither table is created here.
 */
import { readShopHourPricing } from "./hour-rates.ts";
import {
  costCategoryOf,
  costRateChoices,
  costRatesAreFrozen,
  priceCostBlocks,
  priceCostRow,
  type CostBlockKind,
  type CostBlockRecord,
  type CostBlockRow,
  type CostCategory,
  type CostLaborItem,
  type CostLaborLink,
  type CostRateBook,
  type CostRateChoice,
  type PricedCostBlocks,
} from "./cost-blocks-core.ts";
import {
  costHoursAreLive,
  DEFAULT_PM_HOUR_DEFAULTS,
  emptyLaborHourTotals,
  hourBasisOf,
  resolveCostHours,
  type HourBasisId,
  type LaborHourTotals,
  type PmHourDefaults,
} from "./cost-hours-core.ts";
import type { ManagementRates } from "./management-core.ts";
import type { HourRates } from "./parts-labor.ts";
import { cachedColumnExists, cachedColumnSet, cachedTableExists } from "./schema-probe.ts";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

type BlockSql = { id: number; kind: string; enabled: boolean; spread: boolean };
type RowSql = {
  id: number;
  block_id: number;
  sort_order: number;
  row_kind: string;
  description: string;
  hour_code: string | null;
  tab_item_id: number | null;
  hours: number;
  category: string | null;
  amount: number;
  multiplier: number;
  bm_pct: number;
  frozen_rate: number | null;
  frozen_category: string | null;
  hours_mode?: string | null;
  hours_pct?: number | null;
  hours_basis?: string | null;
  hours_pct_follows?: boolean | null;
  hours_basis_qty?: number | null;
  hours_frozen?: boolean | null;
};

async function hasTable(q: Query, name: string): Promise<boolean> {
  return cachedTableExists(q, name);
}

/** True once 0215 has added auto-hours columns. A database mid-migration still prices manual rows. */
async function costHoursReady(q: Query): Promise<boolean> {
  return cachedColumnExists(q, "estimate_cost_rows", "hours_mode");
}

function num(value: number | string | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function rowOf(sql: RowSql): CostBlockRow {
  return {
    id: Number(sql.id),
    sortOrder: num(sql.sort_order),
    rowKind: sql.row_kind === "fixed" ? "fixed" : "hours",
    description: sql.description ?? "",
    hourCode: sql.hour_code,
    tabItemId: sql.tab_item_id == null ? null : Number(sql.tab_item_id),
    hours: num(sql.hours),
    category: costCategoryOf(sql.category),
    amount: num(sql.amount),
    multiplier: num(sql.multiplier),
    bmPct: num(sql.bm_pct),
    frozenRate: sql.frozen_rate == null ? null : num(sql.frozen_rate),
    frozenCategory: costCategoryOf(sql.frozen_category),
    hoursMode: sql.hours_mode === "auto" ? "auto" : "manual",
    hoursPct: sql.hours_pct == null ? null : num(sql.hours_pct),
    hoursBasis: hourBasisOf(sql.hours_basis),
    hoursPctFollows: sql.hours_pct_follows !== false,
    hoursBasisQty: sql.hours_basis_qty == null ? null : num(sql.hours_basis_qty),
    hoursFrozen: sql.hours_frozen === true,
  };
}

async function laborItems(q: Query, shopId: string): Promise<CostLaborItem[]> {
  if (!shopId.trim() || !(await hasTable(q, "tab_items"))) return [];
  const rows = await q<{ id: number; name: string; section: string; unit_cost: number; active: boolean }>(
    `select id, name, section, unit_cost, active
       from tab_items
      where user_id = $1 and section = 'Labor'
      order by sort_order, id`,
    [shopId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name ?? "",
    section: row.section,
    unitCost: num(row.unit_cost),
    active: row.active !== false,
  }));
}

async function laborLinks(q: Query, shopId: string): Promise<CostLaborLink[]> {
  if (!shopId.trim() || !(await hasTable(q, "hour_labor_links"))) return [];
  const rows = await q<{ hour_code: string; tab_item_id: number | null }>(
    `select hour_code, tab_item_id from hour_labor_links where shop_id = $1`,
    [shopId],
  );
  return rows.map((row) => ({
    code: row.hour_code,
    tabItemId: row.tab_item_id == null ? null : Number(row.tab_item_id),
  }));
}

async function readRecords(q: Query, projectId: number): Promise<{ project: CostBlockRecord; field: CostBlockRecord }> {
  const blank = (kind: CostBlockKind): CostBlockRecord => ({ id: 0, kind, enabled: false, spread: false, rows: [] });
  const out = { project: blank("project"), field: blank("field") };
  if (!(projectId > 0) || !(await hasTable(q, "estimate_cost_blocks"))) return out;
  const blocks = await q<BlockSql>(
    `select id, kind, enabled, spread from estimate_cost_blocks where project_id = $1`,
    [projectId],
  );
  if (!blocks.length || !(await hasTable(q, "estimate_cost_rows"))) {
    for (const block of blocks) {
      const kind = block.kind === "field" ? "field" : "project";
      out[kind] = { id: Number(block.id), kind, enabled: block.enabled === true, spread: block.spread === true, rows: [] };
    }
    return out;
  }
  const hoursCols = await costHoursReady(q)
    ? `, r.hours_mode, r.hours_pct, r.hours_basis, r.hours_pct_follows, r.hours_basis_qty, r.hours_frozen`
    : "";
  const rows = await q<RowSql>(
    `select r.id, r.block_id, r.sort_order, r.row_kind, r.description, r.hour_code, r.tab_item_id, r.hours,
            r.category, r.amount, r.multiplier, r.bm_pct, r.frozen_rate, r.frozen_category
            ${hoursCols}
       from estimate_cost_rows r
       join estimate_cost_blocks b on b.id = r.block_id
      where b.project_id = $1
      order by r.sort_order, r.id`,
    [projectId],
  );
  for (const block of blocks) {
    const kind = block.kind === "field" ? "field" : "project";
    out[kind] = {
      id: Number(block.id),
      kind,
      enabled: block.enabled === true,
      spread: block.spread === true,
      rows: rows.filter((row) => Number(row.block_id) === Number(block.id)).map(rowOf),
    };
  }
  return out;
}

const HOUR_TOTAL_SQL = `select
       coalesce(sum(greatest(qty, 0) * greatest(eng_hours, 0)), 0)::float8 as eng,
       coalesce(sum(greatest(qty, 0) * greatest(eng_ot_hours, 0)), 0)::float8 as eng_ot,
       coalesce(sum(greatest(qty, 0) * greatest(shop_hours, 0)), 0)::float8 as shop,
       coalesce(sum(greatest(qty, 0) * greatest(su_db_hours, 0)), 0)::float8 as su_db,
       coalesce(sum(greatest(qty, 0) * greatest(su_db_ot_hours, 0)), 0)::float8 as su_db_ot,
       coalesce(sum(greatest(qty, 0) * greatest(sb_hours, 0)), 0)::float8 as sb,
       coalesce(sum(greatest(qty, 0) * greatest(sb_ot_hours, 0)), 0)::float8 as sb_ot,
       coalesce(sum(greatest(qty, 0) * greatest(shop_wire_hours, 0)), 0)::float8 as shop_wire
     from line_items
    where project_id = $1`;

const LINE_HOUR_COLUMNS = [
  "eng_hours",
  "eng_ot_hours",
  "shop_hours",
  "su_db_hours",
  "su_db_ot_hours",
  "sb_hours",
  "sb_ot_hours",
  "shop_wire_hours",
] as const;

/** A fixture line table from before the hour columns is not an hours basis. */
async function lineHourColumnsReady(q: Query): Promise<boolean> {
  const present = await cachedColumnSet(q, "line_items", LINE_HOUR_COLUMNS);
  return present.size === LINE_HOUR_COLUMNS.length;
}

/** Section line hours for one estimate. Cost-block rows are not line items. */
export async function sectionLaborHourTotals(q: Query, projectId: number): Promise<LaborHourTotals> {
  if (!(projectId > 0) || !(await hasTable(q, "line_items"))) return emptyLaborHourTotals();
  if (!(await lineHourColumnsReady(q))) return emptyLaborHourTotals();
  const rows = await q<{
    eng: number;
    eng_ot: number;
    shop: number;
    su_db: number;
    su_db_ot: number;
    sb: number;
    sb_ot: number;
    shop_wire: number;
  }>(HOUR_TOTAL_SQL, [projectId]);
  const row = rows[0];
  return {
    eng: num(row?.eng),
    engOt: num(row?.eng_ot),
    shop: num(row?.shop),
    suDb: num(row?.su_db),
    suDbOt: num(row?.su_db_ot),
    sb: num(row?.sb),
    sbOt: num(row?.sb_ot),
    shopWire: num(row?.shop_wire),
  };
}

function clampPct(value: number | null | undefined, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1) return fallback;
  return n;
}

export async function readPmHourDefaults(q: Query, shopId: string): Promise<PmHourDefaults> {
  const blank = { ...DEFAULT_PM_HOUR_DEFAULTS };
  if (!shopId.trim() || !(await hasTable(q, "shop_pm_hour_defaults"))) return blank;
  const rows = await q<{ inhouse_pct: number; field_pct: number }>(
    `select inhouse_pct, field_pct from shop_pm_hour_defaults where shop_id = $1`,
    [shopId],
  );
  if (!rows[0]) return blank;
  return {
    inhousePct: clampPct(rows[0].inhouse_pct, blank.inhousePct),
    fieldPct: clampPct(rows[0].field_pct, blank.fieldPct),
  };
}

export type CostHoursAuditField = "mode" | "pct" | "basis" | "company_inhouse" | "company_field";

export async function insertCostHoursAudit(
  q: Query,
  input: {
    shopId: string;
    actorId: string;
    projectId: number | null;
    rowId: number | null;
    field: CostHoursAuditField;
    oldValue: string | null;
    newValue: string;
  },
): Promise<void> {
  if (!input.shopId.trim() || input.oldValue === input.newValue) return;
  if (!(await hasTable(q, "cost_hours_audit"))) return;
  await q(
    `insert into cost_hours_audit (shop_id, actor_id, project_id, row_id, field, old_value, new_value)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [input.shopId, input.actorId, input.projectId, input.rowId, input.field, input.oldValue, input.newValue],
  );
}

function pctAuditValue(follows: boolean, pct: number | null): string {
  const n = pct == null ? "" : String(Math.round(num(pct) * 1e8) / 1e8);
  return follows ? `company:${n}` : `row:${n}`;
}

export async function writePmHourDefaults(
  q: Query,
  shopId: string,
  next: PmHourDefaults,
  actorId: string,
): Promise<PmHourDefaults> {
  const prev = await readPmHourDefaults(q, shopId);
  const saved = {
    inhousePct: clampPct(next.inhousePct, prev.inhousePct),
    fieldPct: clampPct(next.fieldPct, prev.fieldPct),
  };
  if (!(await hasTable(q, "shop_pm_hour_defaults"))) throw new Error("Added PM percents are not ready yet.");
  await q(
    `insert into shop_pm_hour_defaults (shop_id, inhouse_pct, field_pct, updated_at)
     values ($1, $2, $3, now())
     on conflict (shop_id) do update
       set inhouse_pct = excluded.inhouse_pct,
           field_pct = excluded.field_pct,
           updated_at = now()`,
    [shopId, saved.inhousePct, saved.fieldPct],
  );
  await insertCostHoursAudit(q, {
    shopId,
    actorId,
    projectId: null,
    rowId: null,
    field: "company_inhouse",
    oldValue: String(prev.inhousePct),
    newValue: String(saved.inhousePct),
  });
  await insertCostHoursAudit(q, {
    shopId,
    actorId,
    projectId: null,
    rowId: null,
    field: "company_field",
    oldValue: String(prev.fieldPct),
    newValue: String(saved.fieldPct),
  });
  return saved;
}

async function costHourContext(
  q: Query,
  input: { projectId: number; shopId: string; status: string | null; bidState: string | null },
): Promise<{ laborHours: LaborHourTotals; pmDefaults: PmHourDefaults; hoursLive: boolean }> {
  const laborHours = await sectionLaborHourTotals(q, input.projectId);
  const pmDefaults = await readPmHourDefaults(q, input.shopId);
  return { laborHours, pmDefaults, hoursLive: costHoursAreLive(input.status, input.bidState) };
}

export async function loadEstimateCostState(
  q: Query,
  input: {
    projectId: number;
    shopId: string;
    status: string | null;
    bidState: string | null;
    hourRates: HourRates;
    management: ManagementRates;
  },
): Promise<{ blocks: PricedCostBlocks; choices: CostRateChoice[]; pmDefaults: PmHourDefaults }> {
  const items = await laborItems(q, input.shopId);
  const links = await laborLinks(q, input.shopId);
  const book: CostRateBook = {
    frozen: costRatesAreFrozen(input.status, input.bidState),
    hourRates: input.hourRates,
    management: input.management,
    laborItems: items,
    links,
  };
  const hourCtx = await costHourContext(q, input);
  book.laborHours = hourCtx.laborHours;
  book.pmDefaults = hourCtx.pmDefaults;
  book.hoursLive = hourCtx.hoursLive;
  const records = await readRecords(q, input.projectId);
  return { blocks: priceCostBlocks(records, book), choices: costRateChoices(book), pmDefaults: hourCtx.pmDefaults };
}

async function ensureBlock(q: Query, projectId: number, kind: CostBlockKind): Promise<number> {
  const made = await q<{ id: number }>(
    `insert into estimate_cost_blocks (project_id, kind)
     values ($1, $2)
     on conflict (project_id, kind) do update set kind = excluded.kind
     returning id`,
    [projectId, kind],
  );
  const id = Number(made[0]?.id);
  if (!(id > 0)) throw new Error("Could not save that cost block.");
  return id;
}

export async function saveCostFlags(
  q: Query,
  projectId: number,
  kind: CostBlockKind,
  enabled: boolean,
  spread: boolean,
): Promise<void> {
  await q(
    `insert into estimate_cost_blocks (project_id, kind, enabled, spread)
     values ($1, $2, $3, $4)
     on conflict (project_id, kind) do update set enabled = excluded.enabled, spread = excluded.spread`,
    [projectId, kind, enabled, spread],
  );
}

export type CostRowWrite = {
  id?: number;
  rowKind: "hours" | "fixed";
  description: string;
  hourCode: string | null;
  tabItemId: number | null;
  hours: number;
  category: CostCategory | null;
  amount: number;
  multiplier: number;
  bmPct: number;
  hoursMode?: "manual" | "auto";
  hoursPct?: number | null;
  hoursBasis?: string | null;
  hoursPctFollows?: boolean;
};

type StoredHours = {
  hours: number;
  hoursMode: "manual" | "auto";
  hoursPct: number | null;
  hoursBasis: HourBasisId | null;
  hoursPctFollows: boolean;
  hoursBasisQty: number | null;
};

async function storedHoursFor(
  q: Query,
  projectId: number,
  kind: CostBlockKind,
  row: CostRowWrite,
  shopId: string,
): Promise<StoredHours> {
  if (row.rowKind !== "hours" || row.hoursMode !== "auto") {
    return {
      hours: row.hours,
      hoursMode: "manual",
      hoursPct: null,
      hoursBasis: null,
      hoursPctFollows: true,
      hoursBasisQty: null,
    };
  }
  const follows = row.hoursPctFollows !== false;
  const totals = await sectionLaborHourTotals(q, projectId);
  const company = await readPmHourDefaults(q, shopId);
  const resolved = resolveCostHours(
    {
      rowKind: "hours",
      hourCode: row.hourCode,
      hours: row.hours,
      hoursMode: "auto",
      hoursPct: follows ? null : row.hoursPct,
      hoursBasis: row.hoursBasis,
      hoursPctFollows: follows,
    },
    { kind, live: true, totals, company },
  );
  return {
    hours: resolved.hours,
    hoursMode: "auto",
    hoursPct: resolved.pct,
    hoursBasis: resolved.basis,
    hoursPctFollows: follows,
    hoursBasisQty: resolved.basisQty,
  };
}

async function auditHoursChange(
  q: Query,
  input: {
    shopId: string;
    actorId: string;
    projectId: number;
    rowId: number;
    before: { mode: string; pct: string; basis: string } | null;
    after: StoredHours;
  },
): Promise<void> {
  const afterMode = input.after.hoursMode;
  const afterPct = afterMode === "auto" ? pctAuditValue(input.after.hoursPctFollows, input.after.hoursPct) : "manual";
  const afterBasis = afterMode === "auto" ? (input.after.hoursBasis ?? "") : "";
  const beforeMode = input.before?.mode ?? null;
  const beforePct = input.before?.pct ?? null;
  const beforeBasis = input.before?.basis ?? null;
  if (beforeMode === afterMode && beforePct === afterPct && beforeBasis === afterBasis) return;
  if (afterMode === "manual" && (beforeMode == null || beforeMode === "manual")) return;
  await insertCostHoursAudit(q, {
    shopId: input.shopId,
    actorId: input.actorId,
    projectId: input.projectId,
    rowId: input.rowId,
    field: "mode",
    oldValue: beforeMode,
    newValue: afterMode,
  });
  if (afterMode === "auto" || beforeMode === "auto") {
    await insertCostHoursAudit(q, {
      shopId: input.shopId,
      actorId: input.actorId,
      projectId: input.projectId,
      rowId: input.rowId,
      field: "pct",
      oldValue: beforePct,
      newValue: afterPct,
    });
    await insertCostHoursAudit(q, {
      shopId: input.shopId,
      actorId: input.actorId,
      projectId: input.projectId,
      rowId: input.rowId,
      field: "basis",
      oldValue: beforeBasis,
      newValue: afterBasis,
    });
  }
}

async function saveCostRowWithoutAutoHours(q: Query, blockId: number, row: CostRowWrite): Promise<void> {
  if (row.id != null && row.id > 0) {
    const updated = await q<{ id: number }>(
      `update estimate_cost_rows
          set row_kind = $3,
              description = $4,
              hour_code = $5,
              tab_item_id = $6,
              hours = $7,
              category = $8,
              amount = $9,
              multiplier = $10,
              frozen_rate = null,
              frozen_category = null
        where id = $1 and block_id = $2
        returning id`,
      [
        row.id,
        blockId,
        row.rowKind,
        row.description,
        row.hourCode,
        row.tabItemId,
        row.hours,
        row.category,
        row.amount,
        row.multiplier,
      ],
    );
    if (!updated[0]) throw new Error("That cost row is not on this estimate.");
    return;
  }
  const next = await q<{ n: number }>(
    `select coalesce(max(sort_order), -1) + 1 as n from estimate_cost_rows where block_id = $1`,
    [blockId],
  );
  await q(
    `insert into estimate_cost_rows (
       block_id, sort_order, row_kind, description, hour_code, tab_item_id, hours, category, amount, multiplier, bm_pct
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      blockId,
      num(next[0]?.n),
      row.rowKind,
      row.description,
      row.hourCode,
      row.tabItemId,
      row.hours,
      row.category,
      row.amount,
      row.multiplier,
      0,
    ],
  );
}

export async function saveCostRow(
  q: Query,
  projectId: number,
  kind: CostBlockKind,
  row: CostRowWrite,
  audit?: { shopId: string; actorId: string },
): Promise<void> {
  const blockId = await ensureBlock(q, projectId, kind);
  if (!(await costHoursReady(q))) {
    await saveCostRowWithoutAutoHours(q, blockId, row);
    return;
  }
  const stored = await storedHoursFor(q, projectId, kind, row, audit?.shopId ?? "");
  const values = [
    row.rowKind,
    row.description,
    row.hourCode,
    row.tabItemId,
    stored.hours,
    row.category,
    row.amount,
    row.multiplier,
    stored.hoursMode,
    stored.hoursPct,
    stored.hoursBasis,
    stored.hoursPctFollows,
    stored.hoursBasisQty,
  ];
  if (row.id != null && row.id > 0) {
    const previous = await q<{
      hours_mode: string | null;
      hours_pct: number | null;
      hours_basis: string | null;
      hours_pct_follows: boolean | null;
    }>(
      `select hours_mode, hours_pct, hours_basis, hours_pct_follows
         from estimate_cost_rows
        where id = $1 and block_id = $2`,
      [row.id, blockId],
    );
    const updated = await q<{ id: number }>(
      `update estimate_cost_rows
          set row_kind = $3,
              description = $4,
              hour_code = $5,
              tab_item_id = $6,
              hours = $7,
              category = $8,
              amount = $9,
              multiplier = $10,
              hours_mode = $11,
              hours_pct = $12,
              hours_basis = $13,
              hours_pct_follows = $14,
              hours_basis_qty = $15,
              hours_frozen = false,
              frozen_rate = null,
              frozen_category = null
        where id = $1 and block_id = $2
        returning id`,
      [row.id, blockId, ...values],
    );
    if (!updated[0]) throw new Error("That cost row is not on this estimate.");
    if (audit) {
      const prior = previous[0];
      const wasAuto = prior?.hours_mode === "auto";
      await auditHoursChange(q, {
        shopId: audit.shopId,
        actorId: audit.actorId,
        projectId,
        rowId: row.id,
        before: prior
          ? {
              mode: wasAuto ? "auto" : "manual",
              pct: wasAuto ? pctAuditValue(prior.hours_pct_follows !== false, prior.hours_pct == null ? null : num(prior.hours_pct)) : "manual",
              basis: wasAuto ? (prior.hours_basis ?? "") : "",
            }
          : null,
        after: stored,
      });
    }
    return;
  }
  const next = await q<{ n: number }>(
    `select coalesce(max(sort_order), -1) + 1 as n from estimate_cost_rows where block_id = $1`,
    [blockId],
  );
  const inserted = await q<{ id: number }>(
    `insert into estimate_cost_rows (
       block_id, sort_order, row_kind, description, hour_code, tab_item_id, hours, category, amount, multiplier, bm_pct,
       hours_mode, hours_pct, hours_basis, hours_pct_follows, hours_basis_qty
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     returning id`,
    [
      blockId,
      num(next[0]?.n),
      row.rowKind,
      row.description,
      row.hourCode,
      row.tabItemId,
      stored.hours,
      row.category,
      row.amount,
      row.multiplier,
      0,
      stored.hoursMode,
      stored.hoursPct,
      stored.hoursBasis,
      stored.hoursPctFollows,
      stored.hoursBasisQty,
    ],
  );
  const rowId = Number(inserted[0]?.id);
  if (audit && rowId > 0) {
    await auditHoursChange(q, {
      shopId: audit.shopId,
      actorId: audit.actorId,
      projectId,
      rowId,
      before: null,
      after: stored,
    });
  }
}

export async function deleteCostRow(q: Query, projectId: number, rowId: number): Promise<void> {
  const removed = await q<{ id: number }>(
    `delete from estimate_cost_rows
      where id = $1
        and block_id in (select id from estimate_cost_blocks where project_id = $2)
      returning id`,
    [rowId, projectId],
  );
  if (!removed[0]) throw new Error("That cost row is not on this estimate.");
}

/** Remember the rate a draft is using. A rate already stored is left as it is. */
export async function freezeEstimateCostRates(
  q: Query,
  input: { projectId: number; shopId: string; bidState: string | null },
): Promise<void> {
  if (!(input.projectId > 0) || !(await hasTable(q, "estimate_cost_rows"))) return;
  const pricing = await readShopHourPricing(q, input.shopId, { projectId: input.projectId, bidState: input.bidState });
  const items = await laborItems(q, input.shopId);
  const links = await laborLinks(q, input.shopId);
  const hourCtx = await costHourContext(q, {
    projectId: input.projectId,
    shopId: input.shopId,
    status: "estimate",
    bidState: "draft",
  });
  const book: CostRateBook = {
    frozen: false,
    hourRates: pricing.rates,
    management: pricing.management,
    laborItems: items,
    links,
    laborHours: hourCtx.laborHours,
    pmDefaults: hourCtx.pmDefaults,
    hoursLive: true,
  };
  const records = await readRecords(q, input.projectId);
  for (const block of [records.project, records.field]) {
    for (const row of block.rows) {
      if (row.rowKind !== "hours") continue;
      const needRate = row.frozenRate == null || !row.frozenCategory;
      const needHours = row.hoursMode === "auto" && row.hoursFrozen !== true;
      if (!needRate && !needHours) continue;
      const priced = priceCostRow(row, book, block.kind);
      if (needHours) {
        await q(
          `update estimate_cost_rows
              set hours = $2,
                  hours_pct = $3,
                  hours_basis = $4,
                  hours_basis_qty = $5,
                  hours_frozen = true,
                  frozen_rate = $6,
                  frozen_category = $7
            where id = $1 and block_id = $8`,
          [
            row.id,
            priced.hours,
            priced.hoursPct,
            priced.hoursBasis,
            priced.hoursBasisQty,
            row.frozenRate ?? priced.rate,
            row.frozenCategory ?? priced.pricedCategory,
            block.id,
          ],
        );
        continue;
      }
      await q(
        `update estimate_cost_rows
            set frozen_rate = $2, frozen_category = $3
          where id = $1 and block_id = $4`,
        [row.id, row.frozenRate ?? priced.rate, row.frozenCategory ?? priced.pricedCategory, block.id],
      );
    }
  }
}

/** Drop stored rates so the next draft prices from the live Labor list. */
export async function releaseEstimateCostRates(q: Query, projectId: number): Promise<void> {
  if (!(projectId > 0) || !(await hasTable(q, "estimate_cost_rows"))) return;
  const hours = await costHoursReady(q) ? ", hours_frozen = false" : "";
  await q(
    `update estimate_cost_rows
        set frozen_rate = null, frozen_category = null${hours}
      where block_id in (select id from estimate_cost_blocks where project_id = $1)`,
    [projectId],
  );
}

/**
 * Copy both blocks onto another project.
 * A new draft drops the stored rate so it prices from the live list.
 * The won copy keeps the rate the estimate was accepted at.
 */
export async function copyCostBlocks(q: Query, sourceId: number, destId: number, keepFrozen: boolean): Promise<void> {
  if (!(sourceId > 0) || !(destId > 0) || sourceId === destId) return;
  if (!(await hasTable(q, "estimate_cost_blocks"))) return;
  const blocks = await q<BlockSql>(
    `select id, kind, enabled, spread from estimate_cost_blocks where project_id = $1 order by id`,
    [sourceId],
  );
  for (const block of blocks) {
    const made = await q<{ id: number }>(
      `insert into estimate_cost_blocks (project_id, kind, enabled, spread)
       values ($1, $2, $3, $4)
       on conflict (project_id, kind) do update set enabled = excluded.enabled, spread = excluded.spread
       returning id`,
      [destId, block.kind, block.enabled === true, block.spread === true],
    );
    const destBlock = Number(made[0]?.id);
    if (!(destBlock > 0) || !(await hasTable(q, "estimate_cost_rows"))) continue;
    await q(`delete from estimate_cost_rows where block_id = $1`, [destBlock]);
    const hoursReady = await costHoursReady(q);
    await q(
      hoursReady
        ? `insert into estimate_cost_rows (
             block_id, sort_order, row_kind, description, hour_code, tab_item_id, hours, category,
             amount, multiplier, bm_pct, frozen_rate, frozen_category,
             hours_mode, hours_pct, hours_basis, hours_pct_follows, hours_basis_qty, hours_frozen
           )
           select $2, sort_order, row_kind, description, hour_code, tab_item_id, hours, category,
                  amount, multiplier, bm_pct,
                  case when $3::boolean then frozen_rate else null end,
                  case when $3::boolean then frozen_category else null end,
                  hours_mode, hours_pct, hours_basis, hours_pct_follows, hours_basis_qty,
                  case when $3::boolean then hours_frozen else false end
             from estimate_cost_rows
            where block_id = $1
            order by sort_order, id`
        : `insert into estimate_cost_rows (
             block_id, sort_order, row_kind, description, hour_code, tab_item_id, hours, category,
             amount, multiplier, bm_pct, frozen_rate, frozen_category
           )
           select $2, sort_order, row_kind, description, hour_code, tab_item_id, hours, category,
                  amount, multiplier, bm_pct,
                  case when $3::boolean then frozen_rate else null end,
                  case when $3::boolean then frozen_category else null end
             from estimate_cost_rows
            where block_id = $1
            order by sort_order, id`,
      [Number(block.id), destBlock, keepFrozen],
    );
  }
}
