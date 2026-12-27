/**
 * Accounting phase 2: shop settings (basis, fiscal year, retainage, labor), labor cost from time
 * entries, and the P&L / balance sheet on accrual or cash basis.
 *
 * The books are always kept on accrual. Cash-basis reports are derived from them: invoices and
 * bills are left out until paid, and each payment is recognized on its payment date against the
 * invoice's revenue or the bill's expense account. Receipts and labor are cash-basis on their own
 * date (paid by card / cash at purchase; wages paid in the pay period).
 * Pure module (no aliases) so node --test runs it on PGLite.
 */
import {
  AcctError,
  addDays,
  cleanDate,
  ensureChart,
  fromCents,
  postJournal,
  shopUserIds,
  toCents,
  today,
  type AcctViewer,
  type Query,
} from "./accounting-core.ts";
import { timesheetApprovalsOn } from "./approvals-settings.ts";

// ---------------------------------------------------------------- settings

export type Basis = "accrual" | "cash";
export type BookSettings = {
  basis: Basis;
  fiscalYearStartMonth: number;
  retainageArPct: number;
  retainageApPct: number;
  laborBurdenPct: number;
  ownerTime: "exclude" | "rate";
  ownerRate: number;
};

export const DEFAULT_SETTINGS: BookSettings = {
  basis: "accrual",
  fiscalYearStartMonth: 1,
  retainageArPct: 0,
  retainageApPct: 0,
  laborBurdenPct: 0,
  ownerTime: "exclude",
  ownerRate: 0,
};

export async function getSettings(q: Query, v: AcctViewer): Promise<BookSettings> {
  const r = (await q<{
    basis: Basis; fiscal_year_start_month: number; retainage_ar_pct: string; retainage_ap_pct: string;
    labor_burden_pct: string; owner_time: "exclude" | "rate"; owner_rate: string;
  }>(`select basis, fiscal_year_start_month, retainage_ar_pct::text, retainage_ap_pct::text, labor_burden_pct::text, owner_time, owner_rate::text
      from acct_settings where shop_id = $1`, [v.shopId]))[0];
  if (!r) return { ...DEFAULT_SETTINGS };
  return {
    basis: r.basis,
    fiscalYearStartMonth: Number(r.fiscal_year_start_month),
    retainageArPct: Number(r.retainage_ar_pct),
    retainageApPct: Number(r.retainage_ap_pct),
    laborBurdenPct: Number(r.labor_burden_pct),
    ownerTime: r.owner_time,
    ownerRate: Number(r.owner_rate),
  };
}

export function cleanSettings(input: Partial<BookSettings>, base: BookSettings = DEFAULT_SETTINGS): BookSettings {
  const s = { ...base, ...Object.fromEntries(Object.entries(input).filter(([, x]) => x !== undefined)) } as BookSettings;
  if (s.basis !== "accrual" && s.basis !== "cash") throw new AcctError("Basis is accrual or cash.");
  const m = Number(s.fiscalYearStartMonth);
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new AcctError("Fiscal year starts in month 1 to 12.");
  for (const [k, max] of [["retainageArPct", 50], ["retainageApPct", 50], ["laborBurdenPct", 300]] as const) {
    const n = Number(s[k]);
    if (!Number.isFinite(n) || n < 0 || n > max) throw new AcctError(`${k === "laborBurdenPct" ? "Labor burden" : "Retainage"} is 0 to ${max} percent.`);
  }
  if (s.ownerTime !== "exclude" && s.ownerTime !== "rate") throw new AcctError("Owner time is excluded or at an hourly rate.");
  if (!(Number(s.ownerRate) >= 0 && Number(s.ownerRate) <= 1000)) throw new AcctError("Owner rate is $0 to $1,000 an hour.");
  return { ...s, fiscalYearStartMonth: m, ownerRate: Number(s.ownerRate) };
}

export async function saveSettings(q: Query, v: AcctViewer, input: Partial<BookSettings>): Promise<BookSettings> {
  if (!v.canEdit) throw new AcctError("You can view the books but not change them.");
  const s = cleanSettings(input, await getSettings(q, v));
  await q(
    `insert into acct_settings (shop_id, basis, fiscal_year_start_month, retainage_ar_pct, retainage_ap_pct, labor_burden_pct, owner_time, owner_rate, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     on conflict (shop_id) do update set basis = excluded.basis, fiscal_year_start_month = excluded.fiscal_year_start_month,
       retainage_ar_pct = excluded.retainage_ar_pct, retainage_ap_pct = excluded.retainage_ap_pct, labor_burden_pct = excluded.labor_burden_pct,
       owner_time = excluded.owner_time, owner_rate = excluded.owner_rate, updated_by = excluded.updated_by, updated_at = now()`,
    [v.shopId, s.basis, s.fiscalYearStartMonth, s.retainageArPct, s.retainageApPct, s.laborBurdenPct, s.ownerTime, s.ownerRate, v.userId],
  );
  return s;
}

export async function setJobRetainage(q: Query, v: AcctViewer, projectId: number, ar: number | null, ap: number | null): Promise<void> {
  if (!v.canEdit) throw new AcctError("You can view the books but not change them.");
  for (const p of [ar, ap]) if (p !== null && !(p >= 0 && p <= 50)) throw new AcctError("Retainage is 0 to 50 percent.");
  const users = await shopUserIds(q, v);
  const ok = await q(`select 1 from projects where id = $1 and user_id = any($2::text[])`, [projectId, users]);
  if (!ok[0]) throw new AcctError("That job is not on this shop.");
  await q(
    `insert into acct_job_settings (shop_id, project_id, retainage_ar_pct, retainage_ap_pct) values ($1, $2, $3, $4)
     on conflict (shop_id, project_id) do update set retainage_ar_pct = excluded.retainage_ar_pct, retainage_ap_pct = excluded.retainage_ap_pct`,
    [v.shopId, projectId, ar, ap],
  );
}

export async function setPartyRetainage(q: Query, v: AcctViewer, kind: "customer" | "vendor", id: number, pct: number | null): Promise<void> {
  if (!v.canEdit) throw new AcctError("You can view the books but not change them.");
  if (pct !== null && !(pct >= 0 && pct <= 50)) throw new AcctError("Retainage is 0 to 50 percent.");
  const table = kind === "customer" ? "acct_customers" : "acct_vendors";
  const r = await q(`update ${table} set retainage_pct = $1 where id = $2 and shop_id = $3 returning id`, [pct, id, v.shopId]);
  if (!r[0]) throw new AcctError(`${kind === "customer" ? "Customer" : "Vendor"} not found.`);
}

// ---------------------------------------------------------------- fiscal year

/** The fiscal year containing `date` (YYYY-MM-DD), given the month it starts in. */
export function fiscalYear(date: string, startMonth: number): { from: string; to: string; label: string } {
  const d = cleanDate(date);
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7));
  const startYear = m >= startMonth ? y : y - 1;
  const from = `${startYear}-${String(startMonth).padStart(2, "0")}-01`;
  const nextStart = `${startMonth === 1 ? startYear + 1 : startYear + 1}-${String(startMonth).padStart(2, "0")}-01`;
  const to = addDays(nextStart, -1);
  const label = startMonth === 1 ? `FY ${startYear}` : `FY ${startYear}–${String(startYear + 1).slice(2)}`;
  return { from, to, label };
}

// ---------------------------------------------------------------- labor

export async function saveLaborRate(
  q: Query,
  v: AcctViewer,
  input: { userId: string; wage: number | string; burdenPct?: number | string | null; effectiveFrom?: string },
): Promise<void> {
  if (!v.canEdit) throw new AcctError("You can view the books but not change them.");
  const users = await shopUserIds(q, v);
  if (!users.includes(input.userId)) throw new AcctError("That person is not on this shop.");
  const wage = toCents(input.wage);
  if (wage < 0 || wage > 100000) throw new AcctError("Wage is $0 to $1,000 an hour.");
  const burden = input.burdenPct === null || input.burdenPct === undefined || input.burdenPct === "" ? null : Number(input.burdenPct);
  if (burden !== null && !(burden >= 0 && burden <= 300)) throw new AcctError("Burden is 0 to 300 percent.");
  const from = cleanDate(input.effectiveFrom, "2000-01-01");
  await q(
    `insert into acct_labor_rates (shop_id, user_id, wage, burden_pct, effective_from, created_by) values ($1, $2, $3, $4, $5, $6)
     on conflict (shop_id, user_id, effective_from) do update set wage = excluded.wage, burden_pct = excluded.burden_pct`,
    [v.shopId, input.userId, fromCents(wage), burden, from, v.userId],
  );
}

export type LaborPerson = { userId: string; name: string; isOwner: boolean; wage: number | null; burdenPct: number | null; effectiveFrom: string | null };

export async function listLaborPeople(q: Query, v: AcctViewer): Promise<LaborPerson[]> {
  const users = await shopUserIds(q, v);
  const rows = await q<{ user_id: string; name: string | null; role: string | null; wage: string | null; burden_pct: string | null; effective_from: string | null }>(
    `select u.user_id, coalesce(e.name, us.name, us.email, u.user_id) as name, e.role,
            r.wage::text, r.burden_pct::text, r.effective_from::text
     from unnest($1::text[]) as u(user_id)
     left join employees e on e.user_id = u.user_id and e.shop_id = $2
     left join "user" us on us.id = u.user_id
     left join lateral (select wage, burden_pct, effective_from from acct_labor_rates lr
                        where lr.shop_id = $2 and lr.user_id = u.user_id order by effective_from desc limit 1) r on true
     order by 2`,
    [users, v.shopId],
  ).catch(async () =>
    q<{ user_id: string; name: string | null; role: string | null; wage: string | null; burden_pct: string | null; effective_from: string | null }>(
      `select u.user_id, coalesce(e.name, u.user_id) as name, e.role, r.wage::text, r.burden_pct::text, r.effective_from::text
       from unnest($1::text[]) as u(user_id)
       left join employees e on e.user_id = u.user_id and e.shop_id = $2
       left join lateral (select wage, burden_pct, effective_from from acct_labor_rates lr
                          where lr.shop_id = $2 and lr.user_id = u.user_id order by effective_from desc limit 1) r on true
       order by 2`,
      [users, v.shopId],
    ),
  );
  return rows.map((r) => ({
    userId: r.user_id,
    name: r.name ?? r.user_id,
    isOwner: r.user_id === v.shopId || r.role === "owner",
    wage: r.wage === null ? null : Number(r.wage),
    burdenPct: r.burden_pct === null ? null : Number(r.burden_pct),
    effectiveFrom: r.effective_from,
  }));
}

/** Labor cost of one time entry, in cents: hours × wage × (1 + burden). */
export function laborCostCents(hours: number, wage: number, burdenPct: number): number {
  return Math.round(hours * wage * (1 + burdenPct / 100) * 100);
}

export type LaborSync = { posted: number; updated: number; skippedOwner: number; missingRate: string[]; noJob: number };

/**
 * Post job labor cost from time entries: Dr 5000 Job cost: Labor (job, cost code, category "Labor"),
 * Cr 2410 Accrued wages. One entry per time segment; re-running updates entries whose hours or rates
 * changed. Owner time follows the setting (excluded, or at the owner's hourly rate, no burden).
 */
export async function syncLabor(q: Query, v: AcctViewer, opts: { from?: string; to?: string } = {}): Promise<LaborSync> {
  if (!v.canEdit) throw new AcctError("You can view the books but not change them.");
  await ensureChart(q, v.shopId);
  const settings = await getSettings(q, v);
  const users = await shopUserIds(q, v);
  const from = cleanDate(opts.from, "2000-01-01");
  const to = cleanDate(opts.to, today());
  // Labor waits only while timesheet approval is on for this shop (master and the timesheet switch).
  const approvedOnly = (await timesheetApprovalsOn(q, v.shopId))
    ? `and exists (select 1 from time_weeks w where w.user_id = s.user_id
         and w.week_start = date_trunc('week', s.work_date)::date and w.status = 'approved')`
    : "";
  const hasFieldJobs = Boolean((await q<{ t: string | null }>(`select to_regclass('field_jobs')::text as t`))[0]?.t);
  const segs = await q<{
    id: number; user_id: string; work_date: string; hours: string | number; project_id: number | null; cost_code_id: number | null; role: string | null;
  }>(
    `select s.id, s.user_id, s.work_date::text as work_date, s.hours, coalesce(s.project_id, ${hasFieldJobs ? "fp.id" : "null"}) as project_id,
            s.cost_code_id, e.role
     from time_segments s
     ${hasFieldJobs ? `left join field_jobs f on f.id = s.field_job_id
     left join projects fp on fp.number = f.source_ref and fp.user_id = any($1::text[])` : ""}
     left join employees e on e.user_id = s.user_id and e.shop_id = $2
     where s.user_id = any($1::text[]) and s.work_date between $3 and $4 and s.hours > 0
       ${approvedOnly}
     order by s.id`,
    [users, v.shopId, from, to],
  );
  const out: LaborSync = { posted: 0, updated: 0, skippedOwner: 0, missingRate: [], noJob: 0 };
  const missing = new Set<string>();
  for (const s of segs) {
    if (!s.project_id) {
      out.noJob++;
      continue;
    }
    const isOwner = s.user_id === v.shopId || s.role === "owner";
    let cents = 0;
    if (isOwner && settings.ownerTime === "exclude") {
      out.skippedOwner++;
      continue;
    }
    const hours = Number(s.hours);
    if (isOwner) cents = laborCostCents(hours, settings.ownerRate, 0);
    else {
      const rate = (await q<{ wage: string; burden_pct: string | null }>(
        `select wage::text, burden_pct::text from acct_labor_rates where shop_id = $1 and user_id = $2 and effective_from <= $3
         order by effective_from desc limit 1`,
        [v.shopId, s.user_id, s.work_date],
      ))[0];
      if (!rate) {
        missing.add(s.user_id);
        continue;
      }
      cents = laborCostCents(hours, Number(rate.wage), rate.burden_pct === null ? settings.laborBurdenPct : Number(rate.burden_pct));
    }
    if (cents <= 0) continue;
    const key = `t:${s.id}`;
    const had = (await q<{ id: number; total: string }>(
      `select j.id, coalesce(sum(l.debit), 0)::text as total from acct_journal j left join acct_journal_lines l on l.journal_id = j.id
       where j.shop_id = $1 and j.source_type = 'labor' and j.source_id = $2 group by j.id`,
      [v.shopId, key],
    ))[0];
    if (had && toCents(had.total) === cents) continue;
    if (had) await q(`delete from acct_journal where id = $1 and shop_id = $2`, [had.id, v.shopId]);
    await postJournal(q, v, {
      date: s.work_date,
      memo: `Labor ${hours} h`,
      sourceType: "labor",
      sourceId: key,
      lines: [
        { accountCode: "5000", debit: cents, projectId: s.project_id, costCodeId: s.cost_code_id, category: "Labor" },
        { accountCode: "2410", credit: cents, projectId: s.project_id },
      ],
    });
    if (had) out.updated++;
    else out.posted++;
  }
  out.missingRate = [...missing];
  return out;
}

// ---------------------------------------------------------------- reports

export type ReportLine = { code: string; name: string; subtype: string; cents: number };
export type ProfitAndLoss = {
  basis: Basis; from: string; to: string;
  income: ReportLine[]; jobCost: ReportLine[]; overhead: ReportLine[]; otherExpense: ReportLine[];
  incomeCents: number; jobCostCents: number; grossProfitCents: number; overheadCents: number; otherExpenseCents: number; netCents: number;
};

/** Journals left out of cash-basis reports (recognized when paid instead). */
const ACCRUAL_ONLY = ["invoice", "bill"];

/**
 * Signed income/expense amounts by account for a period. Income positive as credit, expense as debit.
 * Cash basis (standard): receipts, including card charges, count as paid on the charge date; labor on
 * the work date. Invoice and bill journals are left out; customer payments add revenue to the invoice's
 * revenue account and bill payments add expense to the bill's account, on the payment date.
 */
async function periodAmounts(q: Query, v: AcctViewer, from: string, to: string, basis: Basis): Promise<Map<number, number>> {
  const rows = await q<{ account_id: number; amt: string }>(
    `select l.account_id,
            sum(case when a.type = 'income' then l.credit - l.debit else l.debit - l.credit end)::text as amt
     from acct_journal_lines l join acct_journal j on j.id = l.journal_id join acct_accounts a on a.id = l.account_id
     where l.shop_id = $1 and j.entry_date between $2 and $3 and a.type in ('income', 'expense')
       and ($4 = 'accrual' or j.source_type <> all($5::text[]))
     group by l.account_id`,
    [v.shopId, from, to, basis, ACCRUAL_ONLY],
  );
  const m = new Map<number, number>();
  for (const r of rows) m.set(Number(r.account_id), toCents(r.amt));
  if (basis === "cash") {
    // Revenue: each customer payment, spread over the invoice's income lines in proportion.
    const inv = await q<{ account_id: number; amt: string }>(
      `select l.account_id, sum(p.amount * (l.credit - l.debit) / nullif(t.total, 0))::text as amt
       from acct_invoice_payments p
       join acct_invoices i on i.id = p.invoice_id
       join acct_journal_lines l on l.journal_id = i.journal_id
       join acct_accounts a on a.id = l.account_id and a.type = 'income'
       join lateral (select sum(l2.debit) as total from acct_journal_lines l2 where l2.journal_id = i.journal_id) t on true
       where p.shop_id = $1 and p.received_on between $2 and $3
       group by l.account_id`,
      [v.shopId, from, to],
    );
    // Expense: each bill payment (and released retainage paid with it) to the bill's expense lines.
    const bills = await q<{ account_id: number; amt: string }>(
      `select l.account_id, sum(p.amount * (l.debit - l.credit) / nullif(b.amount, 0))::text as amt
       from acct_bill_payments p
       join acct_bills b on b.id = p.bill_id
       join acct_journal_lines l on l.journal_id = b.journal_id
       join acct_accounts a on a.id = l.account_id and a.type = 'expense'
       where p.shop_id = $1 and p.paid_on between $2 and $3
       group by l.account_id`,
      [v.shopId, from, to],
    );
    // Opening AR/AP carried in from old books (posted to 3950, not income/expense): on a cash basis
    // the money counts as revenue or expense when it is collected or paid. Invoice tax is left out.
    const openInv = await q<{ account_id: number; amt: string }>(
      `select i.cash_account_id as account_id, sum(p.amount * (i.amount - i.tax) / nullif(i.amount, 0))::text as amt
       from acct_invoice_payments p join acct_invoices i on i.id = p.invoice_id
       where p.shop_id = $1 and i.opening and i.cash_account_id is not null and p.received_on between $2 and $3
       group by i.cash_account_id`,
      [v.shopId, from, to],
    );
    const openBills = await q<{ account_id: number; amt: string }>(
      `select b.cash_account_id as account_id, sum(p.amount)::text as amt
       from acct_bill_payments p join acct_bills b on b.id = p.bill_id
       where p.shop_id = $1 and b.opening and b.cash_account_id is not null and p.paid_on between $2 and $3
       group by b.cash_account_id`,
      [v.shopId, from, to],
    );
    for (const r of [...inv, ...bills, ...openInv, ...openBills]) m.set(Number(r.account_id), (m.get(Number(r.account_id)) ?? 0) + toCents(Number(r.amt).toFixed(4)));
  }
  return m;
}

export async function profitAndLoss(q: Query, v: AcctViewer, opts: { from: string; to: string; basis?: Basis }): Promise<ProfitAndLoss> {
  await ensureChart(q, v.shopId);
  const basis = opts.basis ?? (await getSettings(q, v)).basis;
  const from = cleanDate(opts.from);
  const to = cleanDate(opts.to);
  if (from > to) throw new AcctError("The start date is after the end date.");
  const amounts = await periodAmounts(q, v, from, to, basis);
  const accts = await q<{ id: number; code: string; name: string; type: string; subtype: string }>(
    `select id, code, name, type, subtype from acct_accounts where shop_id = $1 and type in ('income', 'expense') order by code`,
    [v.shopId],
  );
  const pick = (f: (a: { type: string; subtype: string }) => boolean) =>
    accts.filter(f).map((a) => ({ code: a.code, name: a.name, subtype: a.subtype, cents: amounts.get(a.id) ?? 0 })).filter((l) => l.cents !== 0);
  const income = pick((a) => a.type === "income");
  const jobCost = pick((a) => a.subtype === "job_cost");
  const overhead = pick((a) => a.subtype === "overhead");
  const otherExpense = pick((a) => a.type === "expense" && a.subtype !== "job_cost" && a.subtype !== "overhead");
  const sum = (ls: ReportLine[]) => ls.reduce((t, l) => t + l.cents, 0);
  const incomeCents = sum(income);
  const jobCostCents = sum(jobCost);
  const overheadCents = sum(overhead);
  const otherExpenseCents = sum(otherExpense);
  return {
    basis, from, to, income, jobCost, overhead, otherExpense, incomeCents, jobCostCents,
    grossProfitCents: incomeCents - jobCostCents, overheadCents, otherExpenseCents,
    netCents: incomeCents - jobCostCents - overheadCents - otherExpenseCents,
  };
}

export type BalanceSheet = {
  basis: Basis; asOf: string;
  assets: ReportLine[]; liabilities: ReportLine[]; equity: ReportLine[];
  assetsCents: number; liabilitiesCents: number; equityCents: number; balanced: boolean;
};

/** Accounts a cash-basis balance sheet leaves out: receivables and payables. */
const CASH_EXCLUDED = new Set(["ar", "retainage_ar", "ap", "retainage_ap"]);

/**
 * On a cash basis, invoice and bill postings to these accounts wait for the money: 2300 Sales tax
 * payable carries only tax actually collected, and 3950 drops the opening AR/AP (that becomes
 * revenue/expense when collected/paid).
 */
const CASH_DEFERRED_CODES = ["2300", "3950"];

export async function balanceSheet(q: Query, v: AcctViewer, opts: { asOf: string; basis?: Basis }): Promise<BalanceSheet> {
  await ensureChart(q, v.shopId);
  const settings = await getSettings(q, v);
  const basis = opts.basis ?? settings.basis;
  const asOf = cleanDate(opts.asOf);
  const rows = await q<{ code: string; name: string; type: string; subtype: string; d: string; c: string }>(
    `select a.code, a.name, a.type, a.subtype, coalesce(sum(l.debit), 0)::text as d, coalesce(sum(l.credit), 0)::text as c
     from acct_accounts a
     left join acct_journal_lines l on l.account_id = a.id and l.shop_id = $1
       and exists (select 1 from acct_journal j where j.id = l.journal_id and j.entry_date <= $2
                     and ($3 = 'accrual' or not (j.source_type in ('invoice', 'bill') and a.code = any($4::text[]))))
     where a.shop_id = $1 and a.type in ('asset', 'liability', 'equity')
     group by a.id order by a.code`,
    [v.shopId, asOf, basis, CASH_DEFERRED_CODES],
  );
  if (basis === "cash") {
    // Tax share of each customer payment received by asOf.
    const t = (await q<{ amt: string }>(
      `select coalesce(sum(p.amount * i.tax / nullif(i.amount, 0)), 0)::text as amt
       from acct_invoice_payments p join acct_invoices i on i.id = p.invoice_id
       where p.shop_id = $1 and p.received_on <= $2 and i.tax > 0`,
      [v.shopId, asOf],
    ))[0];
    const collected = Math.round(Number(t?.amt ?? 0) * 100);
    const tax = rows.find((r) => r.code === "2300");
    if (tax && collected) tax.c = fromCents(toCents(tax.c) + collected);
  }
  const line = (r: (typeof rows)[number]) => ({
    code: r.code, name: r.name, subtype: r.subtype,
    cents: r.type === "asset" ? toCents(r.d) - toCents(r.c) : toCents(r.c) - toCents(r.d),
  });
  const keep = (r: (typeof rows)[number]) => basis === "accrual" || !CASH_EXCLUDED.has(r.subtype);
  const assets = rows.filter((r) => r.type === "asset" && keep(r)).map(line).filter((l) => l.cents !== 0);
  const liabilities = rows.filter((r) => r.type === "liability" && keep(r)).map(line).filter((l) => l.cents !== 0);
  const equity = rows.filter((r) => r.type === "equity").map(line).filter((l) => l.cents !== 0);
  const fy = fiscalYear(asOf, settings.fiscalYearStartMonth);
  const sum = (ls: ReportLine[]) => ls.reduce((t, l) => t + l.cents, 0);
  // Earnings: before this fiscal year → retained; this fiscal year to date → net income.
  const prior = basis === "accrual" ? (await profitAndLoss(q, v, { from: "1900-01-01", to: addDays(fy.from, -1), basis })).netCents : 0;
  const current = basis === "accrual" ? (await profitAndLoss(q, v, { from: fy.from, to: asOf, basis })).netCents : 0;
  if (basis === "accrual") {
    if (prior) equity.push({ code: "", name: "Retained earnings (prior years)", subtype: "retained_calc", cents: prior });
    if (current) equity.push({ code: "", name: `Net income, ${fy.label} to date`, subtype: "net_income", cents: current });
  } else {
    // Cash basis: earnings are whatever makes the cash-basis sheet balance (receivables/payables removed).
    const plug = sum(assets) - sum(liabilities) - sum(equity);
    if (plug) equity.push({ code: "", name: "Earnings to date (cash basis)", subtype: "net_income", cents: plug });
  }
  const assetsCents = sum(assets);
  const liabilitiesCents = sum(liabilities);
  const equityCents = sum(equity);
  return { basis, asOf, assets, liabilities, equity, assetsCents, liabilitiesCents, equityCents, balanced: assetsCents === liabilitiesCents + equityCents };
}
