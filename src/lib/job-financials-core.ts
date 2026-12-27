/**
 * Job financials for the Jobs screen.
 *
 * Pure math plus the shop-scoped read. A missing figure is null and the screen
 * says "Not tracked yet". A real zero stays zero. Customer purchase orders,
 * a separate plant, a separate cost-to-complete entry, and unpriced revision
 * amounts are not stored.
 *
 * Weeks use the shop calendar (Monday start). The screen does not label a zone.
 */

import type { Query } from "./accounting-core.ts";
import { formatMoney, formatPct, money } from "./money.ts";

export const NOT_TRACKED = "Not tracked yet";

export const JOB_FINANCIALS_FORBIDDEN =
  "Job financials stay with this job's project manager, a manager, an admin, or an owner.";

export const WEEK_LABELS = ["-4 wk", "-3 wk", "-2 wk", "-1 wk"] as const;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type SqlQuery = Query;

/** Null means the figure is not stored. Zero is a real zero. */
export type MoneyFact = number | null;

export type FinancialViewer = {
  userId: string;
  employeeId: number;
  role: string;
  isManager: boolean;
  /** Shop owner role, or the software owner account. */
  isOwner: boolean;
};

export type JobFinancialFacts = {
  baseSoldOrder: MoneyFact;
  /** Approved change orders. Null only when that table cannot be read. */
  approvedRevisions: MoneyFact;
  /** Always null until a customer purchase order is stored on a revision. */
  revisionsWithoutPo: MoneyFact;
  baseEstimateCost: MoneyFact;
  /** Null when an approved revision has a price but no stored cost. */
  estimatedCostWithRevisions: MoneyFact;
  estimatedLaborCost: MoneyFact;
  estimatedNonLaborCost: MoneyFact;
  approvedPurchaseOrders: MoneyFact;
  openPurchaseRequests: MoneyFact;
  laborHoursUsed: number | null;
  estimatedLaborHours: number | null;
  /** Dollars per timesheet hour from the estimate. Null when no rate is stored. */
  laborRate: number | null;
  receivedMaterial: MoneyFact;
  expenseReceipts: MoneyFact;
  unpricedRevisions: MoneyFact;
  poTotal: MoneyFact;
  /** Office on the job. A separate plant is not stored. */
  plant: string | null;
  projectManager: string | null;
  /** Invoice dollars. Null when invoices cannot be read. Zero means none. */
  invoiced: MoneyFact;
  /** Civil date YYYY-MM-DD. */
  completionDate: string | null;
  /**
   * Contribution ratio at the end of each of the last four completed shop weeks,
   * oldest first. Null when a cost dollar has no date, so the past cannot be rebuilt.
   */
  weeklyContributionPct: number[] | null;
};

export type FinancialWarn = "negative" | "over-sold";

export type FinancialRow = {
  id: string;
  label: string;
  help: string;
  text: string;
  warn?: FinancialWarn;
};

export type FinancialChip = {
  id: string;
  label: string;
  help: string;
  text: string;
  warn?: FinancialWarn;
  highlight?: boolean;
};

export type WeekPoint = {
  label: (typeof WEEK_LABELS)[number];
  text: string;
  /** Ratio, or null when that week is not tracked. */
  pct: number | null;
  warn?: "negative";
};

export type DonutPattern = "solid" | "stripe" | "dots" | "diagonal" | "cross";

export type DonutSlice = {
  id: string;
  label: string;
  help: string;
  text: string;
  amount: number | null;
  /** Share of the positive ring. Zero when the slice is missing or negative. */
  share: number;
  pattern: DonutPattern;
  warn?: "negative";
};

export type JobFinancialsPanel = {
  chips: FinancialChip[];
  trend: {
    help: string;
    currentText: string;
    currentWarn?: "negative";
    weeks: WeekPoint[];
    tracked: boolean;
  };
  donut: {
    help: string;
    centerText: string;
    centerWarn?: "negative";
    slices: DonutSlice[];
    note: string;
  };
  order: FinancialRow[];
  cost: FinancialRow[];
  contribution: FinancialRow[];
  /** Actual cost / forecast cost. Null when that ratio is not tracked. */
  projectComplete: number | null;
};

export const FINANCIAL_HELP = {
  baseOrder: "Sell price of the published revision this job was sold from.",
  revisionsOrder: "Approved change orders on this job. A later estimate copy is not included until it is a change order.",
  totalProject: "Base sold order plus approved change orders.",
  revisionsWithoutPo: "Approved revisions with no customer purchase order. CROK does not store a customer purchase order on a revision.",
  committed: "Placed purchase orders plus purchase requests that are still open.",
  actual: "Timesheet hours at the estimate labor rate, plus material received and approved expense receipts. A separate pay rate is not stored.",
  forecast: "Actual cost plus the estimate still left. When spending has passed the estimate, forecast is the actual cost. A separate cost-to-complete entry is not stored.",
  totalProjectCost: "The larger of committed cost and forecast cost.",
  targetInvoice: "Total project times project complete.",
  laborComplete: "Timesheet hours divided by the estimate's labor hours.",
  projectComplete: "Actual cost divided by forecast cost.",
  baseSold: "Base sold order minus the sold estimate's direct cost.",
  totalSold: "Total project minus estimated cost, including revisions when that cost is stored.",
  current: "Total project minus total project cost.",
  expect: "Current contribution plus revisions that have no price yet. An unpriced revision amount is not stored.",
  poTotal: "Placed purchase orders. Open requests are not included.",
  plant: "The office on this job. A separate plant is not stored.",
  projectManager: "The project manager assigned to this job.",
  forecastComplete: "Actual cost divided by forecast cost.",
  invoiced: "Invoices that are not void, divided by the total project. None invoiced is 0%.",
  completionDate: "The job finish date. Empty when that date is not stored.",
  trend: "Contribution percent at the end of each of the last four shop weeks. The large figure is the current percent. Weeks are left blank when a cost has no date.",
  donut: "The sold total split into funds left, labor and other cost to date, and the estimate still left. A negative amount is named in the legend and is not drawn.",
  funds: "Sold total minus labor, other cost, and the estimate still left.",
  laborCost: "Timesheet hours at the estimate labor rate.",
  nonLaborCost: "Material received plus approved expense receipts.",
  laborForecast: "Estimate labor dollars still left after hours worked.",
  nonLaborForecast: "Estimate dollars other than labor still left after material and receipts.",
} as const;

const PLACED = new Set(["ordered", "partial", "received", "closed"]);
const OPEN_REQUEST = new Set(["requested", "quoting", "approved"]);

export function roleKey(role: string): string {
  return role.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function canSeeJobFinancials(viewer: {
  role: string;
  isManager: boolean;
  isOwner: boolean;
  assignedPm: boolean;
}): boolean {
  if (viewer.isOwner || viewer.assignedPm || viewer.isManager) return true;
  const role = roleKey(viewer.role);
  return role === "owner" || role === "admin" || role === "manager";
}

function assignedPm(viewer: FinancialViewer, pmEmployeeId: number | null, pmUserId: string | null): boolean {
  if (viewer.employeeId > 0 && pmEmployeeId != null && viewer.employeeId === pmEmployeeId) return true;
  return Boolean(viewer.userId && pmUserId && viewer.userId === pmUserId);
}

export function shopToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function parseCivil(iso: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

function civilUtc(iso: string): Date | null {
  const p = parseCivil(iso);
  if (!p) return null;
  return new Date(Date.UTC(p.y, p.m - 1, p.d));
}

function isoFromUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addCivilDays(iso: string, days: number): string | null {
  const d = civilUtc(iso);
  if (!d) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return isoFromUtc(d);
}

/** Monday-start shop week. The four dates are the ends of the last four completed weeks, oldest first. */
export function completedWeekEnds(asOf: string): { label: (typeof WEEK_LABELS)[number]; end: string }[] | null {
  const d = civilUtc(asOf);
  if (!d) return null;
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  const monday = addCivilDays(asOf.slice(0, 10), -sinceMonday);
  if (!monday) return null;
  const prevSunday = addCivilDays(monday, -1);
  if (!prevSunday) return null;
  const ends: { label: (typeof WEEK_LABELS)[number]; end: string }[] = [];
  for (let i = 0; i < 4; i += 1) {
    const end = addCivilDays(prevSunday, -7 * (3 - i));
    if (!end) return null;
    ends.push({ label: WEEK_LABELS[i]!, end });
  }
  return ends;
}

export function formatCivilDate(iso: string | null): string {
  if (!iso) return NOT_TRACKED;
  const p = parseCivil(iso);
  if (!p) return NOT_TRACKED;
  return `${MONTHS[p.m - 1]} ${p.d}, ${p.y}`;
}

function finite(n: number | null | undefined): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function moneyText(amount: number | null, warn?: FinancialWarn): { text: string; warn?: FinancialWarn } {
  if (!finite(amount)) return { text: NOT_TRACKED };
  if (warn === "over-sold") return { text: `⚠ Forecast over sold ${formatMoney(amount)}`, warn };
  if (amount < 0 || warn === "negative") return { text: `▼ Negative ${formatMoney(amount)}`, warn: "negative" };
  return { text: formatMoney(amount) };
}

function pctText(ratio: number | null): { text: string; warn?: "negative" } {
  if (!finite(ratio)) return { text: NOT_TRACKED };
  if (ratio < 0) return { text: `▼ Negative ${formatPct(ratio)}`, warn: "negative" };
  return { text: formatPct(ratio) };
}

function pairText(dollars: number | null, ratio: number | null): { text: string; warn?: "negative" } {
  if (!finite(dollars)) return { text: NOT_TRACKED };
  const pct = finite(ratio) ? formatPct(ratio) : NOT_TRACKED;
  if (dollars < 0) return { text: `▼ Negative ${formatMoney(dollars)} · ${pct}`, warn: "negative" };
  return { text: `${formatMoney(dollars)} · ${pct}` };
}

function add(parts: MoneyFact[]): number | null {
  if (parts.some((n) => !finite(n))) return null;
  return money(parts.reduce<number>((sum, n) => sum + (n ?? 0), 0));
}

function sub(a: MoneyFact, b: MoneyFact): number | null {
  if (!finite(a) || !finite(b)) return null;
  return money(a - b);
}

function ratio(part: number | null, whole: number | null): number | null {
  if (!finite(part) || !finite(whole) || whole === 0) return null;
  return part / whole;
}

export function laborDollars(hours: number | null, rate: number | null): number | null {
  if (!finite(hours)) return null;
  if (hours === 0) return 0;
  if (!finite(rate) || rate <= 0) return null;
  return money(hours * rate);
}

export type PurchaseRow = {
  status: string;
  poCost: number | null;
  lineTotal: number;
};

/** Placed orders use the recorded PO amount when it is stored, otherwise the lines. */
export function purchaseAmounts(rows: readonly PurchaseRow[]): { approved: number; open: number; poTotal: number } {
  let approved = 0;
  let open = 0;
  for (const row of rows) {
    const status = row.status.trim().toLowerCase();
    if (status === "rejected") continue;
    const lines = finite(row.lineTotal) ? row.lineTotal : 0;
    const amount = finite(row.poCost) ? row.poCost : lines;
    if (PLACED.has(status)) approved = money(approved + amount);
    else if (OPEN_REQUEST.has(status)) open = money(open + lines);
  }
  return { approved, open, poTotal: approved };
}

export type LaborBucket = { hours: number; rate: number | null };

/**
 * Hour-bucket dollars when every bucket with hours has a rate.
 * Otherwise the labor-section hour lines. Hours of zero are a real zero.
 */
export function priceLabor(
  buckets: readonly LaborBucket[],
  fallbackHours: number,
  fallbackCost: number,
): { hours: number; cost: number | null; rate: number | null } {
  const hours = buckets.reduce((sum, bucket) => sum + (bucket.hours > 0 ? bucket.hours : 0), 0);
  if (hours > 0) {
    const unpriced = buckets.some((bucket) => bucket.hours > 0 && !(finite(bucket.rate) && (bucket.rate ?? 0) > 0));
    if (unpriced) return { hours, cost: null, rate: null };
    const cost = money(buckets.reduce((sum, bucket) => sum + (bucket.hours > 0 ? bucket.hours * (bucket.rate ?? 0) : 0), 0));
    return { hours, cost, rate: hours > 0 ? cost / hours : null };
  }
  if (fallbackHours > 0) {
    if (!(fallbackCost > 0)) return { hours: fallbackHours, cost: null, rate: null };
    const cost = money(fallbackCost);
    return { hours: fallbackHours, cost, rate: cost / fallbackHours };
  }
  return { hours: 0, cost: 0, rate: null };
}

type Built = {
  totalProject: number | null;
  committed: number | null;
  actual: number | null;
  actualLabor: number | null;
  actualNonLabor: number | null;
  laborForecast: number | null;
  nonLaborForecast: number | null;
  forecast: number | null;
  totalProjectCost: number | null;
  projectComplete: number | null;
  currentDollars: number | null;
  currentRatio: number | null;
  forecastOverSold: boolean;
};

function buildFigures(facts: JobFinancialFacts): Built {
  const totalProject = add([facts.baseSoldOrder, facts.approvedRevisions]);
  const committed = add([facts.approvedPurchaseOrders, facts.openPurchaseRequests]);
  const actualLabor = laborDollars(facts.laborHoursUsed, facts.laborRate);
  const actualNonLabor = add([facts.receivedMaterial, facts.expenseReceipts]);
  const actual = add([actualLabor, actualNonLabor]);
  const laborForecast = sub(facts.estimatedLaborCost, actualLabor);
  const nonLaborForecast = sub(facts.estimatedNonLaborCost, actualNonLabor);
  const remaining = add([laborForecast, nonLaborForecast]);
  const forecast = finite(actual) && finite(remaining) ? money(Math.max(actual, actual + remaining)) : null;
  const totalProjectCost = finite(committed) && finite(forecast) ? money(Math.max(committed, forecast)) : null;
  const projectComplete = ratio(actual, forecast);
  const currentDollars = sub(totalProject, totalProjectCost);
  const currentRatio = ratio(currentDollars, totalProject);
  const forecastOverSold = finite(forecast) && finite(totalProject) && forecast > totalProject;
  return {
    totalProject,
    committed,
    actual,
    actualLabor,
    actualNonLabor,
    laborForecast,
    nonLaborForecast,
    forecast,
    totalProjectCost,
    projectComplete,
    currentDollars,
    currentRatio,
    forecastOverSold,
  };
}

function slice(
  id: string,
  label: string,
  help: string,
  amount: number | null,
  pattern: DonutPattern,
  positiveTotal: number,
): DonutSlice {
  if (!finite(amount)) {
    return { id, label, help, text: NOT_TRACKED, amount: null, share: 0, pattern };
  }
  if (amount < 0) {
    return { id, label, help, text: `▼ Negative ${formatMoney(amount)}`, amount, share: 0, pattern, warn: "negative" };
  }
  return {
    id,
    label,
    help,
    text: formatMoney(amount),
    amount,
    share: positiveTotal > 0 ? amount / positiveTotal : 0,
    pattern,
  };
}

export type CostEvent = {
  /** Civil date. Blank when this dollar cannot be placed on a week. */
  date: string;
  laborHours: number;
  nonLabor: number;
  committed: number;
  sold: number;
};

/**
 * Contribution ratio at each completed week end.
 * Null when the estimate is unknown or any dollar in the events has no date.
 */
export function weeklyContributionRatios(
  asOf: string,
  base: {
    sold: number;
    estimatedLaborCost: number;
    estimatedNonLaborCost: number;
    laborRate: number | null;
  } | null,
  events: readonly CostEvent[],
): number[] | null {
  const weeks = completedWeekEnds(asOf);
  if (!weeks || !base || !finite(base.sold)) return null;
  const undated = events.some((event) => !event.date && (event.laborHours || event.nonLabor || event.committed || event.sold));
  if (undated) return null;
  const needsRate = events.some((event) => event.laborHours > 0);
  if (needsRate && !(finite(base.laborRate) && (base.laborRate ?? 0) > 0)) return null;
  const rate = base.laborRate ?? 0;
  const ratios: number[] = [];
  for (const week of weeks) {
    let hours = 0;
    let nonLabor = 0;
    let committed = 0;
    let extraSold = 0;
    for (const event of events) {
      if (!event.date || event.date > week.end) continue;
      hours += event.laborHours;
      nonLabor += event.nonLabor;
      committed += event.committed;
      extraSold += event.sold;
    }
    const actualLabor = money(hours * rate);
    const actualNonLabor = money(nonLabor);
    const actual = money(actualLabor + actualNonLabor);
    const laborForecast = money(base.estimatedLaborCost - actualLabor);
    const nonLaborForecast = money(base.estimatedNonLaborCost - actualNonLabor);
    const forecast = money(Math.max(actual, actual + laborForecast + nonLaborForecast));
    const totalProjectCost = money(Math.max(money(committed), forecast));
    const sold = money(base.sold + extraSold);
    const current = ratio(money(sold - totalProjectCost), sold);
    if (!finite(current)) return null;
    ratios.push(current);
  }
  return ratios;
}

function row(id: string, label: string, help: string, text: string, warn?: FinancialWarn): FinancialRow {
  return warn ? { id, label, help, text, warn } : { id, label, help, text };
}

export function buildJobFinancials(facts: JobFinancialFacts): JobFinancialsPanel {
  const built = buildFigures(facts);
  const baseContribution = sub(facts.baseSoldOrder, facts.baseEstimateCost);
  const totalSold = sub(built.totalProject, facts.estimatedCostWithRevisions);
  const expect = add([built.currentDollars, facts.unpricedRevisions]);
  const forecastWarn = built.forecastOverSold ? "over-sold" : undefined;
  const forecastShown = moneyText(built.forecast, forecastWarn);
  const currentPair = pairText(built.currentDollars, built.currentRatio);
  const currentPct = pctText(built.currentRatio);
  const invoicedPct = ratio(facts.invoiced, built.totalProject);
  const laborComplete = ratio(facts.laborHoursUsed, facts.estimatedLaborHours);

  const amounts = [
    built.actualLabor,
    built.actualNonLabor,
    built.laborForecast,
    built.nonLaborForecast,
  ];
  const funds =
    amounts.every((n) => finite(n)) && finite(built.totalProject)
      ? money((built.totalProject ?? 0) - amounts.reduce<number>((sum, n) => sum + (n ?? 0), 0))
      : null;
  const positiveTotal = [funds, ...amounts].reduce<number>((sum, n) => sum + (finite(n) && n > 0 ? n : 0), 0);
  const slices = [
    slice("funds", "Funds Remaining", FINANCIAL_HELP.funds, funds, "solid", positiveTotal),
    slice("labor-cost", "Labor Cost", FINANCIAL_HELP.laborCost, built.actualLabor, "stripe", positiveTotal),
    slice("nonlabor-cost", "Non-Labor Cost", FINANCIAL_HELP.nonLaborCost, built.actualNonLabor, "dots", positiveTotal),
    slice("labor-forecast", "Labor Forecast", FINANCIAL_HELP.laborForecast, built.laborForecast, "diagonal", positiveTotal),
    slice("nonlabor-forecast", "Non-Labor Forecast", FINANCIAL_HELP.nonLaborForecast, built.nonLaborForecast, "cross", positiveTotal),
  ];
  const missingSlice = slices.some((item) => item.amount == null);
  const negativeSlice = slices.some((item) => item.warn === "negative");
  const note = [
    missingSlice ? "Some amounts are not tracked yet." : "",
    negativeSlice ? "A negative amount is named in the legend and is not drawn." : "",
  ]
    .filter(Boolean)
    .join(" ");

  const weeks: WeekPoint[] = WEEK_LABELS.map((label, index) => {
    const pct = facts.weeklyContributionPct?.[index] ?? null;
    const shown = pctText(pct);
    return { label, text: shown.text, pct: finite(pct) ? pct : null, warn: shown.warn };
  });
  const tracked = Boolean(facts.weeklyContributionPct && facts.weeklyContributionPct.length === 4 && facts.weeklyContributionPct.every((n) => finite(n)));

  const chips: FinancialChip[] = [
    { id: "po-total", label: "PO Total", help: FINANCIAL_HELP.poTotal, ...moneyText(facts.poTotal) },
    { id: "plant", label: "Plant", help: FINANCIAL_HELP.plant, text: facts.plant?.trim() ? facts.plant.trim() : NOT_TRACKED },
    {
      id: "pm",
      label: "Project Manager",
      help: FINANCIAL_HELP.projectManager,
      text: facts.projectManager?.trim() ? facts.projectManager.trim() : NOT_TRACKED,
    },
    {
      id: "forecast-complete",
      label: "Forecast Complete",
      help: FINANCIAL_HELP.forecastComplete,
      ...pctText(built.projectComplete),
      highlight: true,
    },
    { id: "invoiced", label: "% Invoiced", help: FINANCIAL_HELP.invoiced, ...pctText(invoicedPct) },
    { id: "completion", label: "Completion Date", help: FINANCIAL_HELP.completionDate, text: formatCivilDate(facts.completionDate) },
  ];

  return {
    projectComplete: built.projectComplete,
    chips,
    trend: {
      help: FINANCIAL_HELP.trend,
      currentText: currentPct.text,
      currentWarn: currentPct.warn,
      weeks: tracked ? weeks : WEEK_LABELS.map((label) => ({ label, text: NOT_TRACKED, pct: null })),
      tracked,
    },
    donut: {
      help: FINANCIAL_HELP.donut,
      centerText: currentPct.text,
      centerWarn: currentPct.warn,
      slices,
      note,
    },
    order: [
      row("base-order", "Base Sold Order", FINANCIAL_HELP.baseOrder, moneyText(facts.baseSoldOrder).text, moneyText(facts.baseSoldOrder).warn),
      row("revisions-order", "Revisions Order", FINANCIAL_HELP.revisionsOrder, moneyText(facts.approvedRevisions).text),
      row("total-project", "Total Project", FINANCIAL_HELP.totalProject, moneyText(built.totalProject).text),
      row("revisions-without-po", "Revisions w/o P.O.", FINANCIAL_HELP.revisionsWithoutPo, NOT_TRACKED),
    ],
    cost: [
      row("committed", "Committed Cost", FINANCIAL_HELP.committed, moneyText(built.committed).text),
      row("actual", "Actual Cost", FINANCIAL_HELP.actual, moneyText(built.actual).text),
      row("forecast", "Forecast Cost", FINANCIAL_HELP.forecast, forecastShown.text, forecastShown.warn),
      row("total-project-cost", "Total Project Cost", FINANCIAL_HELP.totalProjectCost, moneyText(built.totalProjectCost).text),
      row(
        "target-invoice",
        "Target Invoice Amount",
        FINANCIAL_HELP.targetInvoice,
        moneyText(finite(built.totalProject) && finite(built.projectComplete) ? money(built.totalProject * built.projectComplete) : null).text,
      ),
      row("labor-complete", "Labor Complete", FINANCIAL_HELP.laborComplete, pctText(laborComplete).text, pctText(laborComplete).warn),
      row("project-complete", "Project Complete", FINANCIAL_HELP.projectComplete, pctText(built.projectComplete).text),
    ],
    contribution: [
      row("base-sold", "Base Sold", FINANCIAL_HELP.baseSold, pairText(baseContribution, ratio(baseContribution, facts.baseSoldOrder)).text, pairText(baseContribution, ratio(baseContribution, facts.baseSoldOrder)).warn),
      row("total-sold", "Total Sold", FINANCIAL_HELP.totalSold, pairText(totalSold, ratio(totalSold, built.totalProject)).text, pairText(totalSold, ratio(totalSold, built.totalProject)).warn),
      row("current", "Current", FINANCIAL_HELP.current, currentPair.text, currentPair.warn),
      row("expect", "Expect w/ all", FINANCIAL_HELP.expect, pairText(expect, ratio(expect, built.totalProject)).text, pairText(expect, ratio(expect, built.totalProject)).warn),
    ],
  };
}

type Identity = {
  id: number;
  pmEmployeeId: number | null;
  pmUserId: string | null;
  pmName: string;
  officeName: string;
  sourceProjectId: number | null;
  sourceRef: string;
  sourceRev: number;
};

async function exists(q: SqlQuery, table: string): Promise<boolean> {
  const rows = await q<{ t: string | null }>(`select to_regclass($1) as t`, [`public.${table}`]);
  return Boolean(rows[0]?.t);
}

function num(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function loadIdentity(q: SqlQuery, fieldJobId: number, shopUserIds: string[]): Promise<Identity | null> {
  const employees = await exists(q, "employees");
  const offices = await exists(q, "office_locations");
  const pm = employees ? "e.user_id as pm_user, e.name as pm_name" : "null::text as pm_user, null::text as pm_name";
  const office = offices ? "o.name as office_name" : "null::text as office_name";
  const empJoin = employees ? "left join employees e on e.id = f.pm_employee_id" : "";
  const offJoin = offices ? "left join office_locations o on o.id = f.office_id" : "";
  const rows = await q<{
    id: number;
    pm_employee_id: number | null;
    pm_user: string | null;
    pm_name: string | null;
    office_name: string | null;
    source_project_id: number | null;
    source_ref: string | null;
    source_rev: number | null;
  }>(
    `select f.id, f.pm_employee_id, f.source_project_id, f.source_ref, f.source_rev, ${pm}, ${office}
       from field_jobs f
       ${empJoin}
       ${offJoin}
      where f.id = $1 and f.user_id = any($2::text[])`,
    [fieldJobId, shopUserIds],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    pmEmployeeId: row.pm_employee_id == null ? null : Number(row.pm_employee_id),
    pmUserId: row.pm_user,
    pmName: row.pm_name?.trim() ?? "",
    officeName: row.office_name?.trim() ?? "",
    sourceProjectId: row.source_project_id == null ? null : Number(row.source_project_id),
    sourceRef: row.source_ref?.trim() ?? "",
    sourceRev: Number(row.source_rev) || 0,
  };
}

type ProjectRow = {
  id: number;
  status: string;
  source_estimate_id: number | null;
  number: string;
  job_finish: string | null;
};

const SNAP_HOURS: { field: string; rate: string }[] = [
  { field: "engHours", rate: "eng" },
  { field: "engOtHours", rate: "engOt" },
  { field: "shopHours", rate: "shop" },
  { field: "suDbHours", rate: "field" },
  { field: "suDbOtHours", rate: "suDbOt" },
  { field: "sbHours", rate: "sb" },
  { field: "sbOtHours", rate: "sbOt" },
  { field: "shopWireHours", rate: "wire" },
];

export function moneyFromSnapshot(raw: string | null | undefined): {
  direct: number;
  laborHours: number;
  laborCost: number | null;
  laborRate: number | null;
} | null {
  if (!raw || !raw.trim()) return null;
  let body: { items?: unknown; hourRates?: Record<string, unknown> };
  try {
    body = JSON.parse(raw) as { items?: unknown; hourRates?: Record<string, unknown> };
  } catch {
    return null;
  }
  if (!Array.isArray(body.items) || body.items.length === 0) return null;
  let direct = 0;
  const buckets: LaborBucket[] = SNAP_HOURS.map(() => ({ hours: 0, rate: null }));
  let fallbackHours = 0;
  let fallbackCost = 0;
  const rates = body.hourRates ?? {};
  SNAP_HOURS.forEach((spec, index) => {
    const rate = num(rates[spec.rate]);
    buckets[index] = { hours: 0, rate };
  });
  for (const item of body.items) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const qty = num(row.qty) ?? 0;
    const unitCost = num(row.unitCost) ?? 0;
    direct += qty * unitCost;
    SNAP_HOURS.forEach((spec, index) => {
      const per = num(row[spec.field]) ?? 0;
      buckets[index]!.hours += qty * per;
    });
    const section = String(row.section ?? "");
    const unit = String(row.unit ?? "");
    if (unit === "hr" && (section === "Labor" || section.startsWith("Labor "))) {
      fallbackHours += qty;
      fallbackCost += qty * unitCost;
    }
  }
  const priced = priceLabor(buckets, fallbackHours, fallbackCost);
  return { direct: money(direct), laborHours: priced.hours, laborCost: priced.cost, laborRate: priced.rate };
}

function civilOf(value: unknown): string {
  if (value == null) return "";
  const text = String(value);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return match?.[1] ?? "";
}

export async function readJobFinancials(
  q: SqlQuery,
  input: { shopUserIds: string[]; fieldJobId: number; asOf: string; viewer: FinancialViewer },
): Promise<JobFinancialsPanel> {
  const identity = await loadIdentity(q, input.fieldJobId, input.shopUserIds);
  if (!identity) throw new Error("That job is not on this shop.");
  const allowed = canSeeJobFinancials({
    role: input.viewer.role,
    isManager: input.viewer.isManager,
    isOwner: input.viewer.isOwner,
    assignedPm: assignedPm(input.viewer, identity.pmEmployeeId, identity.pmUserId),
  });
  if (!allowed) throw new Error(JOB_FINANCIALS_FORBIDDEN);
  const facts = await gatherFacts(q, identity, input.shopUserIds, input.asOf);
  return buildJobFinancials(facts);
}

async function gatherFacts(q: SqlQuery, job: Identity, shopUserIds: string[], asOf: string): Promise<JobFinancialFacts> {
  const projectsReady = await exists(q, "projects");
  let jobProject: ProjectRow | null = null;
  let estimate: ProjectRow | null = null;
  if (projectsReady && job.sourceProjectId) {
    const rows = await q<ProjectRow>(
      `select id, status, source_estimate_id, number, job_finish::text as job_finish
         from projects where id = $1 and user_id = any($2::text[])`,
      [job.sourceProjectId, shopUserIds],
    );
    jobProject = rows[0] ?? null;
    const estimateId = jobProject?.source_estimate_id ?? (jobProject?.status === "estimate" ? jobProject.id : null);
    if (estimateId && estimateId !== jobProject?.id) {
      const est = await q<ProjectRow>(
        `select id, status, source_estimate_id, number, job_finish::text as job_finish
           from projects where id = $1 and user_id = any($2::text[])`,
        [estimateId, shopUserIds],
      );
      estimate = est[0] ?? null;
    } else if (jobProject?.status === "estimate") {
      estimate = jobProject;
    }
  }
  if (projectsReady && !estimate && job.sourceRef) {
    const est = await q<ProjectRow>(
      `select id, status, source_estimate_id, number, job_finish::text as job_finish
         from projects
        where number = $1 and user_id = any($2::text[]) and status = 'estimate'
        order by id limit 1`,
      [job.sourceRef, shopUserIds],
    );
    estimate = est[0] ?? null;
  }

  const projectIds = [jobProject?.id, estimate?.id].filter((id): id is number => finite(id) && id > 0);
  const estimateId = estimate?.id ?? null;

  let baseSold: number | null = null;
  let snapMoney: ReturnType<typeof moneyFromSnapshot> = null;
  if (estimateId && (await exists(q, "estimate_revisions"))) {
    const revisions = await q<{ rev: number; status: string; baseline: number; snapshot: string }>(
      `select rev, status, baseline, snapshot from estimate_revisions where project_id = $1 order by rev`,
      [estimateId],
    );
    const match =
      revisions.find((row) => Number(row.rev) === job.sourceRev) ??
      [...revisions].reverse().find((row) => row.status === "purchased") ??
      null;
    if (match) {
      baseSold = num(match.baseline);
      snapMoney = moneyFromSnapshot(match.snapshot);
    }
  }

  let lineDirect: number | null = null;
  let lineLabor = { hours: 0, cost: 0 as number | null, rate: null as number | null };
  if (estimateId && (await exists(q, "line_items"))) {
    const lines = await q<{
      direct: number;
      eng: number;
      eng_ot: number;
      shop: number;
      su_db: number;
      su_db_ot: number;
      sb: number;
      sb_ot: number;
      shop_wire: number;
      hr_hours: number;
      hr_cost: number;
    }>(
      `select coalesce(sum(qty * unit_cost), 0) as direct,
              coalesce(sum(qty * eng_hours), 0) as eng,
              coalesce(sum(qty * eng_ot_hours), 0) as eng_ot,
              coalesce(sum(qty * shop_hours), 0) as shop,
              coalesce(sum(qty * su_db_hours), 0) as su_db,
              coalesce(sum(qty * su_db_ot_hours), 0) as su_db_ot,
              coalesce(sum(qty * sb_hours), 0) as sb,
              coalesce(sum(qty * sb_ot_hours), 0) as sb_ot,
              coalesce(sum(qty * shop_wire_hours), 0) as shop_wire,
              coalesce(sum(case when unit = 'hr' and (section = 'Labor' or section like 'Labor %') then qty else 0 end), 0) as hr_hours,
              coalesce(sum(case when unit = 'hr' and (section = 'Labor' or section like 'Labor %') then qty * unit_cost else 0 end), 0) as hr_cost
         from line_items where project_id = $1`,
      [estimateId],
    );
    const row = lines[0];
    if (row) {
      lineDirect = num(row.direct);
      const rateRows = (await exists(q, "estimate_hour_rates"))
        ? await q<{ hour_code: string; rate: number }>(`select hour_code, rate from estimate_hour_rates where project_id = $1`, [estimateId])
        : [];
      const rateOf = (code: string) => {
        const hit = rateRows.find((item) => item.hour_code === code);
        return hit ? num(hit.rate) : null;
      };
      const buckets: LaborBucket[] = [
        { hours: Number(row.eng) || 0, rate: rateOf("eng") },
        { hours: Number(row.eng_ot) || 0, rate: rateOf("eng_ot") },
        { hours: Number(row.shop) || 0, rate: rateOf("shop") },
        { hours: Number(row.su_db) || 0, rate: rateOf("su_db") },
        { hours: Number(row.su_db_ot) || 0, rate: rateOf("su_db_ot") },
        { hours: Number(row.sb) || 0, rate: rateOf("sb") },
        { hours: Number(row.sb_ot) || 0, rate: rateOf("sb_ot") },
        { hours: Number(row.shop_wire) || 0, rate: rateOf("shop_wire") },
      ];
      lineLabor = priceLabor(buckets, Number(row.hr_hours) || 0, Number(row.hr_cost) || 0);
    }
  }

  const direct = snapMoney ? snapMoney.direct : lineDirect;
  const laborHours = snapMoney ? snapMoney.laborHours : estimateId ? lineLabor.hours : null;
  const laborCost = snapMoney ? snapMoney.laborCost : estimateId ? lineLabor.cost : null;
  const laborRate = snapMoney ? snapMoney.laborRate : estimateId ? lineLabor.rate : null;
  const nonLabor =
    finite(direct) && finite(laborCost) ? money(direct - laborCost) : finite(direct) && laborHours === 0 ? direct : null;

  let approvedRevisions: number | null = null;
  const coEvents: CostEvent[] = [];
  if (projectIds.length && (await exists(q, "change_orders"))) {
    const orders = await q<{ amount: number; created_on: string | null }>(
      `select amount,
              (created_at at time zone 'America/New_York')::date::text as created_on
         from change_orders
        where project_id = any($1::int[]) and status = 'approved'`,
      [projectIds],
    );
    approvedRevisions = money(orders.reduce((sum, row) => sum + (num(row.amount) ?? 0), 0));
    for (const row of orders) {
      const amount = num(row.amount) ?? 0;
      if (!amount) continue;
      coEvents.push({ date: civilOf(row.created_on), laborHours: 0, nonLabor: 0, committed: 0, sold: amount });
    }
  }

  const estimatedCostWithRevisions =
    finite(direct) && finite(approvedRevisions) ? (approvedRevisions === 0 ? direct : null) : null;

  let poTotal: number | null = null;
  let approvedPurchaseOrders: number | null = null;
  let openPurchaseRequests: number | null = null;
  let receivedMaterial: number | null = null;
  const events: CostEvent[] = [...coEvents];
  if (await exists(q, "purchase_requests")) {
    const requests = await q<{
      status: string;
      po_cost: number | null;
      line_total: number;
      requested_on: string | null;
      ordered_on: string | null;
    }>(
      `select r.status, r.po_cost,
              coalesce((select sum(m.qty * m.unit_cost) from job_materials m where m.request_id = r.id), 0) as line_total,
              (r.requested_at at time zone 'America/New_York')::date::text as requested_on,
              (r.ordered_at at time zone 'America/New_York')::date::text as ordered_on
         from purchase_requests r
        where r.field_job_id = $1 and r.status <> 'rejected'`,
      [job.id],
    );
    const amounts = purchaseAmounts(
      requests.map((row) => ({ status: row.status, poCost: num(row.po_cost), lineTotal: Number(row.line_total) || 0 })),
    );
    approvedPurchaseOrders = amounts.approved;
    openPurchaseRequests = amounts.open;
    poTotal = amounts.poTotal;
    for (const row of requests) {
      const status = row.status.trim().toLowerCase();
      const lines = Number(row.line_total) || 0;
      const placed = PLACED.has(status);
      const open = OPEN_REQUEST.has(status);
      if (!placed && !open) continue;
      const amount = placed && finite(num(row.po_cost)) ? (num(row.po_cost) ?? 0) : lines;
      if (!amount) continue;
      const date = placed ? civilOf(row.ordered_on) || civilOf(row.requested_on) : civilOf(row.requested_on);
      events.push({ date, laborHours: 0, nonLabor: 0, committed: amount, sold: 0 });
    }

    const receiptsReady = await exists(q, "purchase_receipt_lines");
    const partial = receiptsReady
      ? await q<{ n: number }>(
          `select count(*)::int as n from purchase_requests r
            where r.field_job_id = $1 and r.status = 'partial'
              and not exists (select 1 from purchase_receipt_lines rl where rl.request_id = r.id)`,
          [job.id],
        )
      : [{ n: 0 }];
    if ((partial[0]?.n ?? 0) > 0) {
      receivedMaterial = null;
      events.push({ date: "", laborHours: 0, nonLabor: 1, committed: 0, sold: 0 });
    } else if (receiptsReady) {
      const dated = await q<{ amount: number; received_on: string | null; blank_cost: number }>(
        `select coalesce(rl.qty * m.unit_cost, 0) as amount,
                (rl.received_at at time zone 'America/New_York')::date::text as received_on,
                case when m.id is null then 1 else 0 end as blank_cost
           from purchase_receipt_lines rl
           join purchase_requests r on r.id = rl.request_id
           left join job_materials m on m.id = rl.material_id
          where r.field_job_id = $1`,
        [job.id],
      );
      if (dated.some((row) => Number(row.blank_cost) > 0)) {
        receivedMaterial = null;
        events.push({ date: "", laborHours: 0, nonLabor: 1, committed: 0, sold: 0 });
      } else {
        const legacy = await q<{ amount: number; received_on: string | null }>(
          `select m.qty * m.unit_cost as amount,
                  coalesce(
                    (r.received_at at time zone 'America/New_York')::date::text,
                    (r.closed_at at time zone 'America/New_York')::date::text,
                    ''
                  ) as received_on
             from job_materials m
             join purchase_requests r on r.id = m.request_id
            where r.field_job_id = $1
              and r.status in ('received', 'closed')
              and not exists (select 1 from purchase_receipt_lines rl where rl.material_id = m.id)`,
          [job.id],
        );
        const receivedRows = [...dated, ...legacy];
        receivedMaterial = money(receivedRows.reduce((sum, row) => sum + (num(row.amount) ?? 0), 0));
        for (const row of receivedRows) {
          const amount = num(row.amount) ?? 0;
          if (!amount) continue;
          events.push({ date: civilOf(row.received_on), laborHours: 0, nonLabor: amount, committed: 0, sold: 0 });
        }
      }
    } else {
      receivedMaterial = 0;
    }
  }

  let expenseReceipts: number | null = null;
  if (await exists(q, "expense_items")) {
    const expenses = await q<{ amount: number; spent_on: string | null }>(
      `select amount,
              coalesce(spent_on::text, (created_at at time zone 'America/New_York')::date::text, '') as spent_on
         from expense_items
        where approval_status = 'approved'
          and (
            project_id = any($1::int[])
            or job_material_id in (select id from job_materials where field_job_id = $2)
          )`,
      [projectIds.length ? projectIds : [0], job.id],
    );
    expenseReceipts = money(expenses.reduce((sum, row) => sum + (num(row.amount) ?? 0), 0));
    for (const row of expenses) {
      const amount = num(row.amount) ?? 0;
      if (!amount) continue;
      events.push({ date: civilOf(row.spent_on), laborHours: 0, nonLabor: amount, committed: 0, sold: 0 });
    }
  }

  let laborHoursUsed: number | null = null;
  if (await exists(q, "time_segments")) {
    const segments = await q<{ hours: number; work_date: string | null }>(
      `select hours, work_date::text as work_date
         from time_segments
        where field_job_id = $1 or project_id = any($2::int[])`,
      [job.id, projectIds.length ? projectIds : [0]],
    );
    laborHoursUsed = segments.reduce((sum, row) => sum + (num(row.hours) ?? 0), 0);
    for (const row of segments) {
      const hours = num(row.hours) ?? 0;
      if (!hours) continue;
      events.push({ date: civilOf(row.work_date), laborHours: hours, nonLabor: 0, committed: 0, sold: 0 });
    }
  }

  let invoiced: number | null = null;
  if (projectIds.length && (await exists(q, "acct_invoices"))) {
    const invoices = await q<{ amount: number }>(
      `select coalesce(sum(amount), 0) as amount
         from acct_invoices
        where status <> 'void' and project_id = any($1::int[])`,
      [projectIds],
    );
    invoiced = num(invoices[0]?.amount) ?? 0;
  }

  const baseSoldKnown = finite(baseSold) ? baseSold : null;
  // Approved change orders store a sell price, not a cost. The estimate still
  // left is known only when there is no approved change order to add.
  const revisionCostKnown = approvedRevisions === 0 && finite(laborCost) && finite(nonLabor);
  const weekly =
    revisionCostKnown && finite(baseSoldKnown)
      ? weeklyContributionRatios(
          asOf,
          {
            sold: baseSoldKnown,
            estimatedLaborCost: laborCost ?? 0,
            estimatedNonLaborCost: nonLabor ?? 0,
            laborRate,
          },
          events,
        )
      : null;

  return {
    baseSoldOrder: baseSoldKnown,
    approvedRevisions,
    revisionsWithoutPo: null,
    baseEstimateCost: finite(direct) ? direct : null,
    estimatedCostWithRevisions,
    estimatedLaborCost: revisionCostKnown ? laborCost : null,
    estimatedNonLaborCost: revisionCostKnown ? nonLabor : null,
    approvedPurchaseOrders,
    openPurchaseRequests,
    laborHoursUsed,
    estimatedLaborHours: estimateId || snapMoney ? laborHours : null,
    laborRate: finite(laborRate) && laborRate > 0 ? laborRate : null,
    receivedMaterial,
    expenseReceipts,
    unpricedRevisions: null,
    poTotal,
    plant: job.officeName || null,
    projectManager: job.pmName || null,
    invoiced,
    completionDate: civilOf(jobProject?.job_finish) || civilOf(estimate?.job_finish) || null,
    weeklyContributionPct: weekly,
  };
}
