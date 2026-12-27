/**
 * Accounting core: double-entry general ledger, job cost, AP and AR.
 *
 * Pure module (no aliases, no TanStack, no database driver) so `node --test` can run it against
 * PGLite. Every statement is filtered by the caller's shop_id. Money is handled in integer cents
 * and stored as numeric(14,2). Every posting must balance (debits = credits); the code checks it
 * before writing and the database checks it again at commit (acct_lines_balanced trigger).
 */

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export class AcctError extends Error {}

export type AcctViewer = { userId: string; shopId: string; canEdit: boolean };

export type AcctRights = { canView: boolean; canEdit: boolean };

/** Roles whose people may change the books (besides owner and developer). */
import { knownSourceFormat } from "./ai-exclude.ts";
import { POSTING_ROLES, approvalsOn, isPostingRole, receiptApprovalsOn, shopUserIds } from "./approvals-settings.ts";
export const ACCT_EDIT_ROLES = POSTING_ROLES;

/** Owner, Admin and Accounting roles post (role slug or label, e.g. "accounting", "Accounting team"). */

/**
 * Who may see and change the books. While the Account screens are stage "new", only the owner and
 * developers get in at all. After go-live: view per the Account grant, edit for owner / admin /
 * accounting roles that also hold an Account grant of edit or better.
 */
export function acctRights(opts: {
  level: string;
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  stageNew: boolean;
}): AcctRights {
  if (opts.isOwner || opts.isDeveloper) return { canView: true, canEdit: true };
  if (opts.stageNew) return { canView: false, canEdit: false };
  // the owner: owner plus anyone in the Accounting or Admin roles post; everyone else views per grants.
  if (isPostingRole(opts.role)) return { canView: true, canEdit: true };
  const canView = opts.level !== "none" && opts.level !== "";
  return { canView, canEdit: false };
}

export function needEdit(v: AcctViewer) {
  if (!v.canEdit) throw new AcctError("You can view the books but not change them.");
}

// ---------------------------------------------------------------- money

/** Parse dollars ("1,234.5", 12.34, "$9") to integer cents. Throws on junk. */
export function toCents(value: unknown): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new AcctError("Amount is not a number.");
    return Math.round(value * 100);
  }
  const s = String(value ?? "").replace(/[$,\s]/g, "");
  if (!s) return 0;
  if (!/^-?\d*(\.\d*)?$/.test(s) || s === "." || s === "-") throw new AcctError(`"${value}" is not an amount.`);
  return Math.round(Number(s) * 100);
}

export function fromCents(c: number): string {
  const sign = c < 0 ? "-" : "";
  const a = Math.abs(Math.round(c));
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

export function cleanDate(value: unknown, fallback?: string): string {
  const s = String(value ?? "").trim().slice(0, 10);
  if (!s && fallback) return fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    throw new AcctError("Use a date like 2026-10-13.");
  }
  return s;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function today(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

// ---------------------------------------------------------------- posting

export type PostLine = {
  accountId?: number;
  accountCode?: string;
  debit?: number; // cents
  credit?: number; // cents
  projectId?: number | null;
  costCodeId?: number | null;
  category?: string;
  vendorId?: number | null;
  customerId?: number | null;
  documentId?: number | null;
  employeeId?: number | null;
  memo?: string;
};

export type PostEntry = {
  date: string;
  memo: string;
  sourceType?: string;
  sourceId?: string;
  /** Import batch format, when this entry was committed from an import. */
  sourceFormat?: string | null;
  lines: PostLine[];
};

/** Throws unless every line is one-sided and positive and total debits equal total credits. */
export function checkBalanced(lines: PostLine[]): { debit: number; credit: number } {
  if (lines.length < 2) throw new AcctError("A journal entry needs at least two lines.");
  let debit = 0;
  let credit = 0;
  for (const l of lines) {
    const d = l.debit ?? 0;
    const c = l.credit ?? 0;
    if (!Number.isInteger(d) || !Number.isInteger(c)) throw new AcctError("Amounts must be whole cents.");
    if (d < 0 || c < 0) throw new AcctError("Debits and credits cannot be negative.");
    if ((d === 0) === (c === 0)) throw new AcctError("Each line is either a debit or a credit.");
    debit += d;
    credit += c;
  }
  if (debit !== credit) {
    throw new AcctError(`Out of balance: debits ${fromCents(debit)} vs credits ${fromCents(credit)}.`);
  }
  return { debit, credit };
}

/** Copy the contractor chart template to this shop (idempotent). */
export async function ensureChart(q: Query, shopId: string): Promise<void> {
  await q(
    `insert into acct_accounts (shop_id, code, name, type, subtype, sort_order)
     select $1, code, name, type, subtype, sort_order from acct_coa_template
     on conflict (shop_id, code) do nothing`,
    [shopId],
  );
  await q(
    `insert into acct_bank_accounts (shop_id, name, account_id)
     select $1, a.name, a.id from acct_accounts a
     where a.shop_id = $1 and a.subtype = 'bank'
       and not exists (select 1 from acct_bank_accounts b where b.shop_id = $1 and b.account_id = a.id)`,
    [shopId],
  );
}

async function accountIds(q: Query, shopId: string): Promise<Map<string, number>> {
  const rows = await q<{ id: number; code: string }>(`select id, code from acct_accounts where shop_id = $1`, [shopId]);
  return new Map(rows.map((r) => [r.code, Number(r.id)]));
}

/**
 * Write one balanced entry in a single statement (journal header + lines), so it lands whole or
 * not at all. A source (receipt, bill, payment) posts once; posting it again returns the first id.
 */
export async function postJournal(q: Query, v: AcctViewer, e: PostEntry): Promise<number> {
  needEdit(v);
  checkBalanced(e.lines);
  const date = cleanDate(e.date);
  const sourceType = e.sourceType || "manual";
  const sourceId = e.sourceId || "";
  if (sourceType !== "manual" && sourceId) {
    const had = await q<{ id: number }>(
      `select id from acct_journal where shop_id = $1 and source_type = $2 and source_id = $3`,
      [v.shopId, sourceType, sourceId],
    );
    if (had[0]) return Number(had[0].id);
  }
  await ensureChart(q, v.shopId);
  const ids = await accountIds(q, v.shopId);
  const owned = new Set(ids.values());
  const rows = e.lines.map((l) => {
    const accountId = l.accountId ?? (l.accountCode ? ids.get(l.accountCode) : undefined);
    if (!accountId || !owned.has(accountId)) throw new AcctError(`Unknown account ${l.accountCode ?? l.accountId}.`);
    return {
      account_id: accountId,
      debit: fromCents(l.debit ?? 0),
      credit: fromCents(l.credit ?? 0),
      project_id: l.projectId ?? null,
      cost_code_id: l.costCodeId ?? null,
      category: (l.category ?? "").slice(0, 40),
      vendor_id: l.vendorId ?? null,
      customer_id: l.customerId ?? null,
      document_id: l.documentId ?? null,
      employee_id: l.employeeId ?? null,
      memo: (l.memo ?? "").slice(0, 300),
    };
  });
  const sourceFormat = knownSourceFormat(e.sourceFormat);
  const out = await q<{ journal_id: number }>(
    `with j as (
       insert into acct_journal (shop_id, entry_date, memo, source_type, source_id, posted_by, source_format)
       values ($1, $2, $3, $4, $5, $6, $7) returning id
     )
     insert into acct_journal_lines
       (journal_id, shop_id, account_id, debit, credit, project_id, cost_code_id, category, vendor_id, customer_id, document_id, employee_id, memo, source_format)
     select j.id, $1, r.account_id, r.debit, r.credit, r.project_id, r.cost_code_id, r.category, r.vendor_id, r.customer_id, r.document_id, r.employee_id, r.memo, $7
     from j, jsonb_to_recordset($8::jsonb) as r(
       account_id int, debit numeric, credit numeric, project_id int, cost_code_id int, category text,
       vendor_id int, customer_id int, document_id int, employee_id int, memo text)
     returning journal_id`,
    [v.shopId, date, e.memo.slice(0, 300), sourceType, sourceId, v.userId, sourceFormat, JSON.stringify(rows)],
  );
  const id = Number(out[0]?.journal_id);
  if (!id) throw new AcctError("The entry did not post.");
  return id;
}

// ---------------------------------------------------------------- receipts -> GL

/** Receipt charge category -> job cost account. */
export const CATEGORY_ACCOUNT: Record<string, string> = {
  Labor: "5000",
  Material: "5100",
  Subcontract: "5200",
  Equipment: "5300",
  Rental: "5310",
  Freight: "5400",
  "Permits & Fees": "5500",
  Consumables: "5600",
  Misc: "5900",
};

export function jobCostAccount(category: string): string {
  return CATEGORY_ACCOUNT[category] ?? "5900";
}

/** Person-level (non-job) receipt category -> overhead account. */
export function overheadAccount(category: string): string {
  const c = category.toLowerCase();
  if (/fuel|gas|vehicle|truck|mileage/.test(c)) return "6100";
  if (/tool|shop|supply|supplies/.test(c)) return "6400";
  if (/office|software|phone|postage/.test(c)) return "6000";
  if (/reimburse/.test(c)) return "6900";
  return "6990";
}

/** Users whose receipts belong to this shop: its employees, the shop's own id, and the caller. */

/** Post one accepted job receipt (expense_items row): Dr job cost, Cr receipts clearing. */
export async function postExpenseItem(q: Query, v: AcctViewer, expenseId: number): Promise<number> {
  needEdit(v);
  const users = await shopUserIds(q, v);
  const rows = await q<{
    id: number; project_id: number; document_id: number | null; vendor: string; amount: string | number;
    spent_on: string | null; cost_code: string; job_cost_code_id: number | null; created_at: string;
    payment_source_id: number | null; user_id: string;
  }>(
    `select id, project_id, document_id, vendor, amount, spent_on::text as spent_on, cost_code, job_cost_code_id, created_at::text,
            payment_source_id, user_id
     from expense_items where id = $1 and user_id = any($2::text[])`,
    [expenseId, users],
  );
  const x = rows[0];
  if (!x) throw new AcctError("That receipt is not on this shop.");
  const amount = toCents(Number(x.amount));
  if (amount <= 0) throw new AcctError("That receipt has no amount.");
  const category = x.cost_code || "Misc";
  const date = x.spent_on ? String(x.spent_on).slice(0, 10) : String(x.created_at).slice(0, 10);
  const vendorId = x.vendor ? await vendorIdFor(q, v, x.vendor) : null;
  return postJournal(q, v, {
    date,
    memo: `Receipt: ${x.vendor || "unknown vendor"}`,
    sourceType: "receipt",
    sourceId: `x:${x.id}`,
    lines: [
      {
        accountCode: jobCostAccount(category), debit: amount, projectId: x.project_id,
        costCodeId: x.job_cost_code_id, category, vendorId, documentId: x.document_id, memo: x.vendor,
      },
      { ...(await receiptCredit(q, v, { sourceId: x.payment_source_id, scope: "job", userId: x.user_id })), credit: amount, projectId: x.project_id, vendorId, documentId: x.document_id, memo: x.vendor },
    ],
  });
}

/** Post one person-level receipt (account_items row) as overhead: Dr overhead, Cr employee reimbursements. */
export async function postAccountItem(q: Query, v: AcctViewer, itemId: number): Promise<number> {
  needEdit(v);
  const users = await shopUserIds(q, v);
  const rows = await q<{
    id: number; document_id: number | null; person_name: string; category: string; amount: string | number;
    spent_on: string | null; notes: string; created_at: string; payment_source_id: number | null; employee_id: number | null; user_id: string;
  }>(
    `select id, document_id, person_name, category, amount, spent_on::text as spent_on, notes, created_at::text,
            payment_source_id, employee_id, user_id
     from account_items where id = $1 and user_id = any($2::text[])`,
    [itemId, users],
  );
  const a = rows[0];
  if (!a) throw new AcctError("That receipt is not on this shop.");
  const amount = toCents(Number(a.amount));
  if (amount <= 0) throw new AcctError("That receipt has no amount.");
  const date = a.spent_on ? String(a.spent_on).slice(0, 10) : String(a.created_at).slice(0, 10);
  const memo = `${a.person_name || "Employee"}: ${a.notes || a.category}`.slice(0, 200);
  return postJournal(q, v, {
    date,
    memo: `Overhead receipt, ${memo}`,
    sourceType: "receipt",
    sourceId: `a:${a.id}`,
    lines: [
      { accountCode: overheadAccount(a.category), debit: amount, category: a.category, documentId: a.document_id, memo },
      { ...(await receiptCredit(q, v, { sourceId: a.payment_source_id, scope: "person", userId: a.user_id, employeeId: a.employee_id })), credit: amount, documentId: a.document_id, memo },
    ],
  });
}

/** Approvals live in core now (approvals-settings.ts). Re-exported so Accounting callers keep working. */
export { approvalsOn, isPostingRole, shopUserIds };

/**
 * Reverse a posted source document (receipt or labor line): a new journal with debits and credits
 * swapped (source_type 'reversal', reverses_id set), and the original's source_id is retired with a
 * "~<id>" suffix so the document can post again once it is re-approved. Returns the reversal id, or
 * 0 when nothing was posted.
 */
export async function reverseSource(q: Query, v: AcctViewer, sourceType: string, sourceId: string, why: string): Promise<number> {
  needEdit(v);
  const orig = (await q<{ id: number; entry_date: string; memo: string; source_format: string | null }>(
    `select id, entry_date::text as entry_date, memo, source_format from acct_journal where shop_id = $1 and source_type = $2 and source_id = $3`,
    [v.shopId, sourceType, sourceId],
  ))[0];
  if (!orig) return 0;
  const lines = await q<{
    account_id: number; debit: string; credit: string; project_id: number | null; cost_code_id: number | null; category: string;
    vendor_id: number | null; customer_id: number | null; document_id: number | null; employee_id: number | null; memo: string;
  }>(
    `select account_id, debit::text as debit, credit::text as credit, project_id, cost_code_id, category, vendor_id, customer_id,
            document_id, employee_id, memo
     from acct_journal_lines where journal_id = $1 order by id`,
    [orig.id],
  );
  await q(`update acct_journal set source_id = $1 where id = $2 and shop_id = $3`, [`${sourceId}~${orig.id}`, orig.id, v.shopId]);
  const id = await postJournal(q, v, {
    date: today(),
    memo: `Reversal of #${orig.id}: ${why}`.slice(0, 300),
    sourceType: "reversal",
    sourceId: `${sourceType}:${sourceId}~${orig.id}`,
    sourceFormat: orig.source_format,
    lines: lines.map((l) => ({
      accountId: Number(l.account_id),
      debit: toCents(l.credit),
      credit: toCents(l.debit),
      projectId: l.project_id,
      costCodeId: l.cost_code_id,
      category: l.category,
      vendorId: l.vendor_id,
      customerId: l.customer_id,
      documentId: l.document_id,
      employeeId: l.employee_id,
      memo: l.memo,
    })),
  });
  await q(`update acct_journal set reverses_id = $1 where id = $2 and shop_id = $3`, [orig.id, id, v.shopId]);
  return id;
}

/** Post every approved receipt on this shop that is not in the ledger yet. */
export async function syncReceipts(q: Query, v: AcctViewer): Promise<{ posted: number; failed: number }> {
  needEdit(v);
  const users = await shopUserIds(q, v);
  // Receipt approval is the master switch and the receipt switch for this shop. Off: post every receipt.
  const onlyApproved = (await receiptApprovalsOn(q, v.shopId)) ? "and approval_status = 'approved'" : "";
  const xs = await q<{ id: number }>(
    `select x.id from expense_items x
     where x.user_id = any($1::text[]) and x.amount > 0 ${onlyApproved}
       and not exists (select 1 from acct_journal j where j.shop_id = $2 and j.source_type = 'receipt' and j.source_id = 'x:' || x.id)
     order by x.id limit 500`,
    [users, v.shopId],
  );
  const as = await q<{ id: number }>(
    `select a.id from account_items a
     where a.user_id = any($1::text[]) and a.amount > 0 ${onlyApproved}
       and not exists (select 1 from acct_journal j where j.shop_id = $2 and j.source_type = 'receipt' and j.source_id = 'a:' || a.id)
     order by a.id limit 500`,
    [users, v.shopId],
  );
  let posted = 0;
  let failed = 0;
  for (const r of xs) await postExpenseItem(q, v, r.id).then(() => posted++, () => failed++);
  for (const r of as) await postAccountItem(q, v, r.id).then(() => posted++, () => failed++);
  return { posted, failed };
}

// ---------------------------------------------------------------- payment sources

export type PaymentSourceKind = "card" | "cash" | "personal" | "bank";
export type PaymentSource = { id: number; name: string; kind: PaymentSourceKind; accountId: number; accountCode: string; last4: string; isDefault: boolean; active: boolean };

/** Every shop starts with a company card (default), petty cash, and personal (reimbursable). */
export async function ensurePaymentSources(q: Query, v: AcctViewer): Promise<void> {
  await ensureChart(q, v.shopId);
  const had = await q(`select 1 from acct_payment_sources where shop_id = $1 limit 1`, [v.shopId]);
  if (had[0]) return;
  const seed: [string, PaymentSourceKind, string, boolean, number][] = [
    ["Company card", "card", "2060", true, 1],
    ["Petty cash", "cash", "1020", false, 2],
    ["Personal (reimburse)", "personal", "2100", false, 3],
  ];
  for (const [name, kind, code, isDefault, sort] of seed) {
    await q(
      `insert into acct_payment_sources (shop_id, name, kind, account_id, is_default, sort_order)
       select $1, $2, $3, a.id, $5, $6 from acct_accounts a where a.shop_id = $1 and a.code = $4
       on conflict (shop_id, lower(name)) do nothing`,
      [v.shopId, name, kind, code, isDefault, sort],
    );
  }
}

export async function listPaymentSources(q: Query, v: AcctViewer): Promise<PaymentSource[]> {
  await ensurePaymentSources(q, v);
  const rows = await q<{ id: number; name: string; kind: PaymentSourceKind; account_id: number; code: string; last4: string; is_default: boolean; active: boolean }>(
    `select s.id, s.name, s.kind, s.account_id, a.code, s.last4, s.is_default, s.active
     from acct_payment_sources s join acct_accounts a on a.id = s.account_id
     where s.shop_id = $1 order by s.active desc, s.sort_order, s.name`,
    [v.shopId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, accountId: r.account_id, accountCode: r.code, last4: r.last4, isDefault: r.is_default, active: r.active }));
}

/** Which GL accounts a source may post to, by kind. */
export function sourceAccountOk(kind: PaymentSourceKind, account: { type: string; subtype: string }): boolean {
  if (kind === "card") return account.type === "liability";
  if (kind === "personal") return account.type === "liability";
  return account.type === "asset" && (account.subtype === "bank" || account.subtype === "cash");
}

export async function savePaymentSource(
  q: Query,
  v: AcctViewer,
  input: { id?: number; name: string; kind: PaymentSourceKind; accountCode: string; last4?: string; isDefault?: boolean; active?: boolean },
): Promise<number> {
  needEdit(v);
  await ensurePaymentSources(q, v);
  const name = cleanName(input.name, "Name").slice(0, 80);
  if (!["card", "cash", "personal", "bank"].includes(input.kind)) throw new AcctError("Pick card, cash, personal or bank.");
  const last4 = String(input.last4 ?? "").trim();
  if (!/^[0-9]{0,4}$/.test(last4)) throw new AcctError("Last 4 is up to four digits.");
  const acct = (await q<{ id: number; type: string; subtype: string }>(
    `select id, type, subtype from acct_accounts where shop_id = $1 and code = $2 and active`,
    [v.shopId, input.accountCode],
  ))[0];
  if (!acct) throw new AcctError(`Unknown account ${input.accountCode}.`);
  if (!sourceAccountOk(input.kind, acct)) throw new AcctError("That account does not fit this kind of payment source.");
  const dupe = await q(`select 1 from acct_payment_sources where shop_id = $1 and lower(name) = lower($2) and id <> $3`, [v.shopId, name, input.id ?? 0]);
  if (dupe[0]) throw new AcctError(`${name} already exists.`);
  const rows = input.id
    ? await q<{ id: number }>(
        `update acct_payment_sources set name = $1, kind = $2, account_id = $3, last4 = $4, active = $5
         where id = $6 and shop_id = $7 returning id`,
        [name, input.kind, acct.id, last4, input.active !== false, input.id, v.shopId],
      )
    : await q<{ id: number }>(
        `insert into acct_payment_sources (shop_id, name, kind, account_id, last4, sort_order)
         values ($1, $2, $3, $4, $5, (select coalesce(max(sort_order), 0) + 1 from acct_payment_sources where shop_id = $1)) returning id`,
        [v.shopId, name, input.kind, acct.id, last4],
      );
  const id = rows[0]?.id;
  if (!id) throw new AcctError("Payment source not found.");
  if (input.isDefault) {
    await q(`update acct_payment_sources set is_default = (id = $1) where shop_id = $2`, [id, v.shopId]);
  }
  return id;
}

/** Employee record for a user on this shop (for reimbursements), if any. */
async function employeeForUser(q: Query, v: AcctViewer, userId: string): Promise<number | null> {
  const r = await q<{ id: number }>(`select id from employees where shop_id = $1 and user_id = $2 limit 1`, [v.shopId, userId]).catch(() => []);
  return r[0]?.id ?? null;
}

/**
 * The credit side of a receipt: the payment source's account. No source picked: job receipts use
 * the shop's default source (a company card), person receipts the personal (reimbursable) source.
 * Personal sources carry the employee so the shop knows whom it owes.
 */
export async function receiptCredit(
  q: Query,
  v: AcctViewer,
  opts: { sourceId: number | null; scope: "job" | "person"; userId: string; employeeId?: number | null },
): Promise<{ accountId: number; employeeId: number | null }> {
  await ensurePaymentSources(q, v);
  const pick = opts.sourceId
    ? `select id, kind, account_id from acct_payment_sources where shop_id = $1 and id = $2`
    : opts.scope === "job"
      ? `select id, kind, account_id from acct_payment_sources where shop_id = $1 and active and $2::int is null order by is_default desc, sort_order limit 1`
      : `select id, kind, account_id from acct_payment_sources where shop_id = $1 and active and kind = 'personal' and $2::int is null order by sort_order limit 1`;
  const src = (await q<{ id: number; kind: string; account_id: number }>(pick, [v.shopId, opts.sourceId]))[0];
  if (!src) throw new AcctError("Set up a payment source first.");
  const employeeId = src.kind === "personal" ? (opts.employeeId ?? (await employeeForUser(q, v, opts.userId))) : null;
  return { accountId: src.account_id, employeeId };
}

/** Change how a posted receipt was paid. Moves the credit line (amounts and balance unchanged). */
export async function setReceiptSource(
  q: Query,
  v: AcctViewer,
  input: { expenseId?: number; accountItemId?: number; sourceId: number; employeeId?: number | null },
): Promise<void> {
  needEdit(v);
  const users = await shopUserIds(q, v);
  const isJob = Boolean(input.expenseId);
  const table = isJob ? "expense_items" : "account_items";
  const id = input.expenseId ?? input.accountItemId ?? 0;
  const item = (await q<{ user_id: string; employee_id?: number | null }>(
    `select user_id${isJob ? "" : ", employee_id"} from ${table} where id = $1 and user_id = any($2::text[])`,
    [id, users],
  ))[0];
  if (!item) throw new AcctError("That receipt is not on this shop.");
  const src = (await q(`select 1 from acct_payment_sources where id = $1 and shop_id = $2 and active`, [input.sourceId, v.shopId]))[0];
  if (!src) throw new AcctError("Payment source not found.");
  if (input.employeeId) {
    const e = await q(`select 1 from employees where id = $1 and shop_id = $2`, [input.employeeId, v.shopId]);
    if (!e[0]) throw new AcctError("That person is not on this shop.");
  }
  const sourceKey = `${isJob ? "x" : "a"}:${id}`;
  const paid = await q(
    `select 1 from acct_journal_lines l join acct_journal j on j.id = l.journal_id
     where j.shop_id = $1 and j.source_type = 'receipt' and j.source_id = $2 and l.credit > 0 and l.employee_id is not null
       and exists (select 1 from acct_reimbursements r where r.shop_id = $1 and r.employee_id = l.employee_id and r.created_at > j.created_at)`,
    [v.shopId, sourceKey],
  );
  if (paid[0]) throw new AcctError("This person has been paid back since. Change it with a journal entry instead.");
  const credit = await receiptCredit(q, v, { sourceId: input.sourceId, scope: isJob ? "job" : "person", userId: item.user_id, employeeId: input.employeeId ?? item.employee_id ?? null });
  await q(`update ${table} set payment_source_id = $1 where id = $2`, [input.sourceId, id]);
  await q(
    `update acct_journal_lines l set account_id = $1, employee_id = $2
     from acct_journal j
     where l.journal_id = j.id and j.shop_id = $3 and j.source_type = 'receipt' and j.source_id = $4 and l.credit > 0`,
    [credit.accountId, credit.employeeId, v.shopId, sourceKey],
  );
}

export type Owed = { employeeId: number | null; name: string; owedCents: number };

/** What the shop owes each person for receipts they paid themselves (balance of reimbursable lines). */
export async function listOwed(q: Query, v: AcctViewer): Promise<Owed[]> {
  const rows = await q<{ employee_id: number | null; name: string | null; owed: string }>(
    `select l.employee_id, e.name, (sum(l.credit) - sum(l.debit))::text as owed
     from acct_journal_lines l join acct_accounts a on a.id = l.account_id
     left join employees e on e.id = l.employee_id
     where l.shop_id = $1 and a.subtype = 'reimburse'
     group by l.employee_id, e.name having sum(l.credit) - sum(l.debit) <> 0 order by e.name nulls last`,
    [v.shopId],
  );
  return rows.map((r) => ({ employeeId: r.employee_id, name: r.name ?? "Not assigned to a person", owedCents: toCents(r.owed) }));
}

/** Pay a person back. Dr employee reimbursements, Cr bank. Cannot pay more than owed. */
export async function payReimbursement(
  q: Query,
  v: AcctViewer,
  input: { employeeId: number; amount: number | string; paidOn?: string; bankCode?: string; reference?: string },
): Promise<number> {
  needEdit(v);
  const owed = (await listOwed(q, v)).find((o) => o.employeeId === input.employeeId);
  const amount = toCents(input.amount);
  if (amount <= 0) throw new AcctError("Enter the amount.");
  if (!owed || amount > owed.owedCents) throw new AcctError(`That is more than the ${fromCents(owed?.owedCents ?? 0)} owed.`);
  const bank = await bankAccount(q, v, input.bankCode ?? "1000");
  const on = cleanDate(input.paidOn, today());
  const r = await q<{ id: number }>(
    `insert into acct_reimbursements (shop_id, employee_id, paid_on, amount, bank_account_id, reference, created_by)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [v.shopId, input.employeeId, on, fromCents(amount), bank, String(input.reference ?? "").slice(0, 60), v.userId],
  );
  const id = r[0].id;
  try {
    const jid = await postJournal(q, v, {
      date: on,
      memo: `Reimburse ${owed.name}`,
      sourceType: "reimbursement",
      sourceId: String(id),
      lines: [
        { accountCode: "2100", debit: amount, employeeId: input.employeeId },
        { accountId: bank, credit: amount, employeeId: input.employeeId },
      ],
    });
    await q(`update acct_reimbursements set journal_id = $1 where id = $2`, [jid, id]);
    return id;
  } catch (err) {
    await q(`delete from acct_reimbursements where id = $1 and journal_id is null`, [id]);
    throw err;
  }
}

// ---------------------------------------------------------------- retainage defaults

/** First set value wins: document > job > customer/vendor > shop default. */
export function pickRetainagePct(...levels: (number | string | null | undefined)[]): number {
  for (const l of levels) {
    if (l === null || l === undefined || l === "") continue;
    const n = Number(l);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

export async function retainageDefaults(
  q: Query,
  v: AcctViewer,
  side: "ar" | "ap",
  opts: { projectId?: number | null; customerId?: number; vendorId?: number },
): Promise<number> {
  const shop = (await q<{ p: string | null }>(`select retainage_${side}_pct::text as p from acct_settings where shop_id = $1`, [v.shopId]))[0]?.p;
  const job = opts.projectId
    ? (await q<{ p: string | null }>(`select retainage_${side}_pct::text as p from acct_job_settings where shop_id = $1 and project_id = $2`, [v.shopId, opts.projectId]))[0]?.p
    : null;
  const party = side === "ar"
    ? opts.customerId ? (await q<{ p: string | null }>(`select retainage_pct::text as p from acct_customers where id = $1 and shop_id = $2`, [opts.customerId, v.shopId]))[0]?.p : null
    : opts.vendorId ? (await q<{ p: string | null }>(`select retainage_pct::text as p from acct_vendors where id = $1 and shop_id = $2`, [opts.vendorId, v.shopId]))[0]?.p : null;
  return pickRetainagePct(job, party, shop);
}

// ---------------------------------------------------------------- cost codes

export async function projectInShop(q: Query, v: AcctViewer, projectId: number): Promise<void> {
  const users = await shopUserIds(q, v);
  const ok = await q(`select 1 from projects where id = $1 and user_id = any($2::text[])`, [projectId, users]);
  if (!ok[0]) throw new AcctError("That job is not on this shop.");
}

/** A job cost code (job_cost_codes, managed on the Job screen). */
export type CostCode = { id: number; code: string; description: string };

/**
 * Cost codes live on the Job screen's job (field_jobs); receipts and ledger lines carry the
 * estimate/job record (projects). The two share the job number, so codes are matched by number
 * within this shop.
 */
export async function listJobCostCodes(q: Query, v: AcctViewer, projectId: number): Promise<CostCode[]> {
  const ready = await q<{ t: string | null; f: string | null }>(
    `select to_regclass('job_cost_codes')::text as t, to_regclass('field_jobs')::text as f`,
  );
  if (!ready[0]?.t || !ready[0]?.f) return [];
  const users = await shopUserIds(q, v);
  const rows = await q<{ id: number; code: string; description: string }>(
    `select c.id, c.code, c.description
     from job_cost_codes c
     join field_jobs f on f.id = c.field_job_id
     join projects p on (p.number = f.source_ref or p.number = f.number)
     where p.id = $1 and p.user_id = any($2::text[]) and f.user_id = any($2::text[]) and c.active
     order by c.sort_order, c.id`,
    [projectId, users],
  );
  return rows.map((r) => ({ id: Number(r.id), code: r.code, description: r.description }));
}

/** Put a posted job receipt on one of its job's cost codes (or none). Moves the ledger line too. */
export async function setReceiptCostCode(q: Query, v: AcctViewer, expenseId: number, costCodeId: number | null): Promise<void> {
  needEdit(v);
  const users = await shopUserIds(q, v);
  const x = (await q<{ project_id: number }>(
    `select project_id from expense_items where id = $1 and user_id = any($2::text[])`,
    [expenseId, users],
  ))[0];
  if (!x) throw new AcctError("That receipt is not on this shop.");
  if (costCodeId) {
    const codes = await listJobCostCodes(q, v, x.project_id);
    if (!codes.some((c) => c.id === costCodeId)) throw new AcctError("That cost code is not on this job.");
  }
  await q(`update expense_items set job_cost_code_id = $1 where id = $2`, [costCodeId, expenseId]);
  await q(
    `update acct_journal_lines l set cost_code_id = $1
     from acct_journal j
     where l.journal_id = j.id and j.shop_id = $2 and j.source_type = 'receipt' and j.source_id = $3 and l.debit > 0`,
    [costCodeId, v.shopId, `x:${expenseId}`],
  );
}

// ---------------------------------------------------------------- vendors / customers

export type Vendor = { id: number; name: string; termsDays: number; is1099: boolean; email: string; phone: string; openCents: number };
export type Customer = { id: number; name: string; termsDays: number; email: string; openCents: number };

export function cleanName(raw: unknown, what = "Name"): string {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) throw new AcctError(`${what} is required.`);
  return s.slice(0, 200);
}

export async function vendorIdFor(q: Query, v: AcctViewer, name: string): Promise<number> {
  const clean = cleanName(name, "Vendor");
  const rows = await q<{ id: number }>(
    `insert into acct_vendors (shop_id, name) values ($1, $2)
     on conflict (shop_id, lower(name)) do update set name = acct_vendors.name returning id`,
    [v.shopId, clean],
  );
  return Number(rows[0].id);
}

export async function saveVendor(
  q: Query,
  v: AcctViewer,
  input: { id?: number; name: string; termsDays?: number; is1099?: boolean; email?: string; phone?: string },
): Promise<number> {
  needEdit(v);
  const name = cleanName(input.name, "Vendor");
  const terms = Math.max(0, Math.min(365, Math.round(input.termsDays ?? 30)));
  if (input.id) {
    const r = await q<{ id: number }>(
      `update acct_vendors set name = $1, terms_days = $2, is_1099 = $3, email = $4, phone = $5
       where id = $6 and shop_id = $7 returning id`,
      [name, terms, Boolean(input.is1099), input.email ?? "", input.phone ?? "", input.id, v.shopId],
    );
    if (!r[0]) throw new AcctError("Vendor not found.");
    return r[0].id;
  }
  const id = await vendorIdFor(q, v, name);
  await q(`update acct_vendors set terms_days = $1, is_1099 = $2, email = $3, phone = $4 where id = $5 and shop_id = $6`, [
    terms, Boolean(input.is1099), input.email ?? "", input.phone ?? "", id, v.shopId,
  ]);
  return id;
}

export async function listVendors(q: Query, v: AcctViewer): Promise<Vendor[]> {
  const rows = await q<{ id: number; name: string; terms_days: number; is_1099: boolean; email: string; phone: string; open: string }>(
    `select ve.id, ve.name, ve.terms_days, ve.is_1099, ve.email, ve.phone,
            coalesce((select sum(b.amount - b.retainage + b.retainage_released - b.paid) from acct_bills b
                      where b.vendor_id = ve.id and b.shop_id = $1 and b.status = 'open'), 0)::text as open
     from acct_vendors ve where ve.shop_id = $1 order by ve.name`,
    [v.shopId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, termsDays: r.terms_days, is1099: r.is_1099, email: r.email, phone: r.phone, openCents: toCents(r.open) }));
}

export async function customerIdFor(q: Query, v: AcctViewer, name: string): Promise<number> {
  const clean = cleanName(name, "Customer");
  const rows = await q<{ id: number }>(
    `insert into acct_customers (shop_id, name) values ($1, $2)
     on conflict (shop_id, lower(name)) do update set name = acct_customers.name returning id`,
    [v.shopId, clean],
  );
  return Number(rows[0].id);
}

/** Make a customer for every job's client that is not one yet. */
export async function customersFromJobs(q: Query, v: AcctViewer): Promise<number> {
  needEdit(v);
  const users = await shopUserIds(q, v);
  const rows = await q<{ client: string }>(
    `select distinct trim(client) as client from projects
     where user_id = any($1::text[]) and trim(client) <> '' and coalesce(is_test, false) = false`,
    [users],
  );
  let made = 0;
  for (const r of rows) {
    const had = await q(`select 1 from acct_customers where shop_id = $1 and lower(name) = lower($2)`, [v.shopId, r.client]);
    if (!had[0]) {
      await customerIdFor(q, v, r.client);
      made++;
    }
  }
  return made;
}

export async function listCustomers(q: Query, v: AcctViewer): Promise<Customer[]> {
  const rows = await q<{ id: number; name: string; terms_days: number; email: string; open: string }>(
    `select c.id, c.name, c.terms_days, c.email,
            coalesce((select sum(i.amount - i.retainage + i.retainage_released - i.paid) from acct_invoices i
                      where i.customer_id = c.id and i.shop_id = $1 and i.status = 'open'), 0)::text as open
     from acct_customers c where c.shop_id = $1 order by c.name`,
    [v.shopId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, termsDays: r.terms_days, email: r.email, openCents: toCents(r.open) }));
}

// ---------------------------------------------------------------- AP

export type BillInput = {
  vendorId?: number;
  vendorName?: string;
  billNo?: string;
  billDate: string;
  dueDate?: string;
  projectId?: number | null;
  costCodeId?: number | null;
  category?: string;
  accountCode?: string;
  amount: number | string;
  /** Dollar amount held back. Leave out to use retainagePct, then job > vendor > shop default %. */
  retainage?: number | string;
  retainagePct?: number | string;
  documentId?: number | null;
  memo?: string;
  /** An open bill carried in from old books: debits 3950 Opening balance equity, not an expense. */
  opening?: boolean;
  /** Set when an import committed this bill. Copied onto the bill and its journal. */
  sourceFormat?: string | null;
  /**
   * Sales/use tax paid on the purchase, included in amount. It posts as its own line to the same cost
   * account (tax paid on materials is part of their cost) and shows on the tax report.
   */
  tax?: number | string;
  taxRateId?: number | null;
};

export type Bill = {
  id: number; vendorId: number; vendor: string; billNo: string; billDate: string; dueDate: string;
  projectId: number | null; jobNumber: string; category: string; accountCode: string;
  amountCents: number; retainageCents: number; retainageReleasedCents: number; paidCents: number; openCents: number; status: string;
  documentId: number | null; memo: string;
};

/** Enter a vendor bill. Dr job cost (with a job) or the chosen/overhead account; Cr AP (and retainage payable). */
export async function createBill(q: Query, v: AcctViewer, input: BillInput): Promise<number> {
  needEdit(v);
  await ensureChart(q, v.shopId);
  const amount = toCents(input.amount);
  if (amount <= 0) throw new AcctError("Enter the bill amount.");
  let vendorId = input.vendorId ?? 0;
  if (vendorId) {
    const ok = await q(`select 1 from acct_vendors where id = $1 and shop_id = $2`, [vendorId, v.shopId]);
    if (!ok[0]) throw new AcctError("Vendor not found.");
  } else vendorId = await vendorIdFor(q, v, input.vendorName ?? "");
  const projectId = input.projectId || null;
  if (projectId) await projectInShop(q, v, projectId);
  const hasRet = input.retainage !== undefined && input.retainage !== "";
  const hasPct = input.retainagePct !== undefined && input.retainagePct !== "";
  const retPct = hasPct ? Number(input.retainagePct) : await retainageDefaults(q, v, "ap", { projectId, vendorId });
  const retainage = hasRet ? toCents(input.retainage) : retainageOf(amount, retPct);
  if (retainage < 0 || retainage >= amount) throw new AcctError("Retainage must be less than the bill.");
  const category = String(input.category ?? "").slice(0, 40);
  const costCode = input.accountCode || (projectId ? jobCostAccount(category || "Misc") : "6990");
  const accountCode = input.opening ? "3950" : costCode;
  const tax = input.tax === undefined || input.tax === "" ? 0 : toCents(input.tax);
  if (tax < 0 || tax >= amount) throw new AcctError("Purchase tax must be less than the bill.");
  if (input.taxRateId) {
    const ok = await q(`select 1 from acct_tax_rates where id = $1 and shop_id = $2`, [input.taxRateId, v.shopId]);
    if (!ok[0]) throw new AcctError("Tax rate not found.");
  }
  const acct = (await q<{ id: number; type: string }>(
    `select id, type from acct_accounts where shop_id = $1 and code = $2 and active`,
    [v.shopId, accountCode],
  ))[0];
  if (!acct) throw new AcctError(`Unknown account ${accountCode}.`);
  if (!input.opening && acct.type !== "expense" && acct.type !== "asset") throw new AcctError("Bills post to an expense or asset account.");
  const billDate = cleanDate(input.billDate, today());
  const terms = (await q<{ terms_days: number }>(`select terms_days from acct_vendors where id = $1`, [vendorId]))[0]?.terms_days ?? 30;
  const dueDate = input.dueDate ? cleanDate(input.dueDate) : addDays(billDate, terms);
  // Opening bills count as expense on a cash basis when paid: remember the cost account they would have hit.
  const cashAcct = input.opening
    ? (await q<{ id: number }>(`select id from acct_accounts where shop_id = $1 and code = $2 and type = 'expense'`, [v.shopId, costCode]))[0]?.id ?? null
    : null;
  const sourceFormat = knownSourceFormat(input.sourceFormat);
  const rows = await q<{ id: number }>(
    `insert into acct_bills (shop_id, vendor_id, bill_no, bill_date, due_date, project_id, cost_code_id, category,
                             account_id, amount, retainage, document_id, memo, created_by, tax, tax_rate_id, opening, cash_account_id, source_format)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) returning id`,
    [
      v.shopId, vendorId, String(input.billNo ?? "").slice(0, 60), billDate, dueDate, projectId, input.costCodeId || null,
      category, acct.id, fromCents(amount), fromCents(retainage), input.documentId || null, String(input.memo ?? "").slice(0, 300), v.userId,
      fromCents(tax), input.taxRateId || null, !!input.opening, cashAcct, sourceFormat,
    ],
  );
  const billId = rows[0].id;
  const base = { projectId, costCodeId: input.costCodeId || null, category, vendorId, documentId: input.documentId || null };
  const lines: PostLine[] = [
    { accountId: acct.id, debit: amount - tax, ...base },
    ...(tax > 0 ? [{ accountId: acct.id, debit: tax, ...base, memo: "Purchase tax" }] : []),
    { accountCode: "2000", credit: amount - retainage, projectId, vendorId },
  ];
  if (retainage > 0) lines.push({ accountCode: "2150", credit: retainage, projectId, vendorId });
  try {
    const journalId = await postJournal(q, v, { date: billDate, memo: `Bill ${input.billNo || billId}`, sourceType: "bill", sourceId: String(billId), sourceFormat, lines });
    await q(`update acct_bills set journal_id = $1 where id = $2`, [journalId, billId]);
  } catch (err) {
    await q(`delete from acct_bills where id = $1 and journal_id is null`, [billId]);
    throw err;
  }
  return billId;
}

/** Turn an unposted scanned document (vendor invoice) into an AP bill. Refuses receipts already posted as paid. */
export async function billFromDocument(
  q: Query,
  v: AcctViewer,
  input: { documentId: number; category?: string; costCodeId?: number | null; dueDate?: string },
): Promise<number> {
  needEdit(v);
  const users = await shopUserIds(q, v);
  const doc = (await q<{ id: number; project_id: number | null; facts: string; filename: string }>(
    `select id, project_id, facts, filename from documents where id = $1 and user_id = any($2::text[])`,
    [input.documentId, users],
  ))[0];
  if (!doc) throw new AcctError("That document is not on this shop.");
  const paid = await q(`select 1 from expense_items where document_id = $1 union all select 1 from account_items where document_id = $1`, [doc.id]);
  if (paid[0]) throw new AcctError("That receipt is already posted as paid. It cannot also be a bill.");
  const had = await q<{ id: number }>(`select id from acct_bills where shop_id = $1 and document_id = $2`, [v.shopId, doc.id]);
  if (had[0]) return had[0].id;
  let facts: { vendor?: string; amount?: number; spentOn?: string; costCode?: string } = {};
  try {
    facts = JSON.parse(doc.facts || "{}");
  } catch {
    facts = {};
  }
  return createBill(q, v, {
    vendorName: facts.vendor || "Unknown vendor",
    billDate: facts.spentOn || today(),
    dueDate: input.dueDate,
    projectId: doc.project_id,
    costCodeId: input.costCodeId,
    category: input.category || facts.costCode || "Material",
    amount: facts.amount ?? 0,
    documentId: doc.id,
    memo: doc.filename,
  });
}

export async function payBill(
  q: Query,
  v: AcctViewer,
  input: { billId: number; amount: number | string; paidOn?: string; bankCode?: string; method?: string; reference?: string },
): Promise<number> {
  needEdit(v);
  const bill = (await q<{ id: number; vendor_id: number; project_id: number | null; amount: string; retainage: string; retainage_released: string; paid: string; status: string; bill_no: string }>(
    `select id, vendor_id, project_id, amount::text, retainage::text, retainage_released::text, paid::text, status, bill_no from acct_bills where id = $1 and shop_id = $2`,
    [input.billId, v.shopId],
  ))[0];
  if (!bill) throw new AcctError("Bill not found.");
  if (bill.status !== "open") throw new AcctError("That bill is not open.");
  const open = toCents(bill.amount) - toCents(bill.retainage) + toCents(bill.retainage_released) - toCents(bill.paid);
  const amount = toCents(input.amount);
  if (amount <= 0) throw new AcctError("Enter the payment amount.");
  if (amount > open) throw new AcctError(`Payment is more than the ${fromCents(open)} still owed.`);
  const bank = await bankAccount(q, v, input.bankCode ?? "1000");
  const paidOn = cleanDate(input.paidOn, today());
  const pay = await q<{ id: number }>(
    `insert into acct_bill_payments (shop_id, bill_id, paid_on, amount, bank_account_id, method, reference, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [v.shopId, bill.id, paidOn, fromCents(amount), bank, String(input.method ?? "check").slice(0, 20), String(input.reference ?? "").slice(0, 60), v.userId],
  );
  const payId = pay[0].id;
  try {
    const jid = await postJournal(q, v, {
      date: paidOn,
      memo: `Pay bill ${bill.bill_no || bill.id}`,
      sourceType: "bill_payment",
      sourceId: String(payId),
      lines: [
        { accountCode: "2000", debit: amount, vendorId: bill.vendor_id, projectId: bill.project_id },
        { accountId: bank, credit: amount, vendorId: bill.vendor_id },
      ],
    });
    await q(`update acct_bill_payments set journal_id = $1 where id = $2`, [jid, payId]);
  } catch (err) {
    await q(`delete from acct_bill_payments where id = $1 and journal_id is null`, [payId]);
    throw err;
  }
  await q(
    `update acct_bills set paid = paid + $1, status = case when paid + $1 >= amount then 'paid' else 'open' end
     where id = $2 and shop_id = $3`,
    [fromCents(amount), bill.id, v.shopId],
  );
  return payId;
}

/** Release retainage held from a sub so it can be paid. Dr retainage payable, Cr AP. */
export async function releaseBillRetainage(q: Query, v: AcctViewer, billId: number, on?: string): Promise<number> {
  needEdit(v);
  const b = (await q<{ id: number; vendor_id: number; project_id: number | null; bill_no: string; retainage: string; retainage_released: string; status: string }>(
    `select id, vendor_id, project_id, bill_no, retainage::text, retainage_released::text, status from acct_bills where id = $1 and shop_id = $2`,
    [billId, v.shopId],
  ))[0];
  if (!b) throw new AcctError("Bill not found.");
  const held = toCents(b.retainage) - toCents(b.retainage_released);
  if (held <= 0) throw new AcctError("No retainage is held on that bill.");
  const jid = await postJournal(q, v, {
    date: cleanDate(on, today()),
    memo: `Release retainage, bill ${b.bill_no || b.id}`,
    sourceType: "bill_retainage_release",
    sourceId: String(b.id),
    lines: [
      { accountCode: "2150", debit: held, projectId: b.project_id, vendorId: b.vendor_id },
      { accountCode: "2000", credit: held, projectId: b.project_id, vendorId: b.vendor_id },
    ],
  });
  await q(`update acct_bills set retainage_released = retainage, status = 'open' where id = $1 and shop_id = $2`, [b.id, v.shopId]);
  return jid;
}

async function bankAccount(q: Query, v: AcctViewer, code: string): Promise<number> {
  await ensureChart(q, v.shopId);
  const r = (await q<{ id: number }>(
    `select a.id from acct_accounts a where a.shop_id = $1 and a.code = $2 and a.subtype = 'bank'`,
    [v.shopId, code],
  ))[0];
  if (!r) throw new AcctError("Pick a bank account.");
  return r.id;
}

export async function listBills(q: Query, v: AcctViewer): Promise<Bill[]> {
  const rows = await q<{
    id: number; vendor_id: number; vendor: string; bill_no: string; bill_date: string; due_date: string; project_id: number | null;
    job_number: string | null; category: string; code: string; amount: string; retainage: string; retainage_released: string; paid: string; status: string;
    document_id: number | null; memo: string;
  }>(
    `select b.id, b.vendor_id, ve.name as vendor, b.bill_no, b.bill_date::text, b.due_date::text, b.project_id, p.number as job_number,
            b.category, a.code, b.amount::text, b.retainage::text, b.retainage_released::text, b.paid::text, b.status, b.document_id, b.memo
     from acct_bills b join acct_vendors ve on ve.id = b.vendor_id join acct_accounts a on a.id = b.account_id
     left join projects p on p.id = b.project_id
     where b.shop_id = $1 order by b.status = 'open' desc, b.due_date, b.id desc limit 500`,
    [v.shopId],
  );
  return rows.map((r) => {
    const amountCents = toCents(r.amount);
    const retainageCents = toCents(r.retainage);
    const paidCents = toCents(r.paid);
    const retainageReleasedCents = toCents(r.retainage_released);
    return {
      retainageReleasedCents,
      id: r.id, vendorId: r.vendor_id, vendor: r.vendor, billNo: r.bill_no, billDate: r.bill_date, dueDate: r.due_date,
      projectId: r.project_id, jobNumber: r.job_number ?? "", category: r.category, accountCode: r.code,
      amountCents, retainageCents, paidCents, openCents: r.status === "open" ? amountCents - retainageCents + retainageReleasedCents - paidCents : 0,
      status: r.status, documentId: r.document_id, memo: r.memo,
    };
  });
}

// ---------------------------------------------------------------- AR

export type InvoiceInput = {
  customerId?: number;
  customerName?: string;
  projectId?: number | null;
  invoiceNo?: string;
  kind?: "standard" | "progress";
  invoiceDate: string;
  dueDate?: string;
  amount: number | string;
  retainagePct?: number | string;
  memo?: string;
  /** Sales tax on top of the amount, one line per rate/jurisdiction (computed by the tax module). */
  taxLines?: InvoiceTaxLine[];
  materialsBase?: number | string;
  exemptCert?: string;
  /** An open invoice carried in from old books: credits 3950 Opening balance equity, not revenue. */
  opening?: boolean;
  /** Set when an import committed this invoice. Copied onto the invoice and its journal. */
  sourceFormat?: string | null;
};

export type InvoiceTaxLine = { rateId: number | null; jurisdiction: string; ratePct: number; baseCents: number; taxCents: number };

export type Invoice = {
  id: number; customerId: number; customer: string; projectId: number | null; jobNumber: string; invoiceNo: string;
  kind: string; invoiceDate: string; dueDate: string; amountCents: number; retainagePct: number; retainageCents: number;
  retainageReleasedCents: number; paidCents: number; openCents: number; status: string; memo: string;
};

/** Retainage withheld on a progress bill, rounded to the cent. */
export function retainageOf(amountCents: number, pct: number): number {
  if (!(pct >= 0 && pct <= 50)) throw new AcctError("Retainage is 0 to 50 percent.");
  return Math.round((amountCents * pct) / 100);
}

async function nextInvoiceNo(q: Query, v: AcctViewer): Promise<string> {
  const r = await q<{ n: number }>(
    `select coalesce(max(nullif(regexp_replace(invoice_no, '\\D', '', 'g'), '')::bigint), 0) + 1 as n
     from acct_invoices where shop_id = $1 and invoice_no ~ '^INV-[0-9]+$'`,
    [v.shopId],
  );
  return `INV-${String(Number(r[0]?.n ?? 1)).padStart(5, "0")}`;
}

/** Bill a customer. Dr AR (net of retainage) and retainage receivable; Cr contract revenue. */
export async function createInvoice(q: Query, v: AcctViewer, input: InvoiceInput): Promise<number> {
  needEdit(v);
  await ensureChart(q, v.shopId);
  const amount = toCents(input.amount);
  if (amount <= 0) throw new AcctError("Enter the invoice amount.");
  let customerId = input.customerId ?? 0;
  if (customerId) {
    const ok = await q(`select 1 from acct_customers where id = $1 and shop_id = $2`, [customerId, v.shopId]);
    if (!ok[0]) throw new AcctError("Customer not found.");
  } else customerId = await customerIdFor(q, v, input.customerName ?? "");
  const projectId = input.projectId || null;
  if (projectId) await projectInShop(q, v, projectId);
  const pct = input.retainagePct !== undefined && input.retainagePct !== ""
    ? Number(input.retainagePct)
    : await retainageDefaults(q, v, "ar", { projectId, customerId });
  if (!Number.isFinite(pct)) throw new AcctError("Retainage is 0 to 50 percent.");
  const retainage = retainageOf(amount, pct);
  const invoiceDate = cleanDate(input.invoiceDate, today());
  const terms = (await q<{ terms_days: number }>(`select terms_days from acct_customers where id = $1`, [customerId]))[0]?.terms_days ?? 30;
  const dueDate = input.dueDate ? cleanDate(input.dueDate) : addDays(invoiceDate, terms);
  const invoiceNo = (input.invoiceNo ?? "").trim().slice(0, 40) || (await nextInvoiceNo(q, v));
  const dupe = await q(`select 1 from acct_invoices where shop_id = $1 and invoice_no = $2`, [v.shopId, invoiceNo]);
  if (dupe[0]) throw new AcctError(`Invoice ${invoiceNo} already exists.`);
  const kind = input.kind === "progress" ? "progress" : "standard";
  const taxLines = (input.taxLines ?? []).filter((t) => t.taxCents > 0);
  const tax = taxLines.reduce((a, t) => a + t.taxCents, 0);
  const materialsBase = input.materialsBase === undefined || input.materialsBase === "" ? null : fromCents(toCents(input.materialsBase));
  // amount on the invoice row is what the customer owes (work + tax); retainage is held on the work only.
  const sourceFormat = knownSourceFormat(input.sourceFormat);
  const rows = await q<{ id: number }>(
    `insert into acct_invoices (shop_id, customer_id, project_id, invoice_no, kind, invoice_date, due_date, amount, retainage_pct, retainage, memo, created_by, tax, materials_base, tax_exempt_cert,
                                opening, cash_account_id, source_format)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
             case when $16 then (select id from acct_accounts where shop_id = $1 and code = '4000') end, $17) returning id`,
    [v.shopId, customerId, projectId, invoiceNo, kind, invoiceDate, dueDate, fromCents(amount + tax), pct, fromCents(retainage), String(input.memo ?? "").slice(0, 300), v.userId,
      fromCents(tax), materialsBase, String(input.exemptCert ?? "").slice(0, 80), !!input.opening, sourceFormat],
  );
  const id = rows[0].id;
  const lines: PostLine[] = [{ accountCode: "1100", debit: amount + tax - retainage, projectId, customerId }];
  if (retainage > 0) lines.push({ accountCode: "1150", debit: retainage, projectId, customerId });
  lines.push({ accountCode: input.opening ? "3950" : "4000", credit: amount, projectId, customerId });
  for (const t of taxLines) {
    lines.push({ accountCode: "2300", credit: t.taxCents, projectId, customerId, memo: `Sales tax ${t.jurisdiction} ${t.ratePct}%`.trim() });
    await q(`insert into acct_invoice_tax (shop_id, invoice_id, tax_rate_id, jurisdiction, base, rate, tax) values ($1, $2, $3, $4, $5, $6, $7)`,
      [v.shopId, id, t.rateId, t.jurisdiction.slice(0, 80), fromCents(t.baseCents), t.ratePct, fromCents(t.taxCents)]);
  }
  try {
    const jid = await postJournal(q, v, { date: invoiceDate, memo: `Invoice ${invoiceNo}`, sourceType: "invoice", sourceId: String(id), sourceFormat, lines });
    await q(`update acct_invoices set journal_id = $1 where id = $2`, [jid, id]);
  } catch (err) {
    await q(`delete from acct_invoices where id = $1 and journal_id is null`, [id]);
    throw err;
  }
  return id;
}

async function invoiceRow(q: Query, v: AcctViewer, id: number) {
  const r = (await q<{ id: number; customer_id: number; project_id: number | null; invoice_no: string; amount: string; retainage: string; retainage_released: string; paid: string; status: string }>(
    `select id, customer_id, project_id, invoice_no, amount::text, retainage::text, retainage_released::text, paid::text, status
     from acct_invoices where id = $1 and shop_id = $2`,
    [id, v.shopId],
  ))[0];
  if (!r) throw new AcctError("Invoice not found.");
  return r;
}

/** Release held retainage to normal AR so it can be collected. Dr AR, Cr retainage receivable. */
export async function releaseRetainage(q: Query, v: AcctViewer, invoiceId: number, on?: string): Promise<number> {
  needEdit(v);
  const inv = await invoiceRow(q, v, invoiceId);
  const held = toCents(inv.retainage) - toCents(inv.retainage_released);
  if (held <= 0) throw new AcctError("No retainage is held on that invoice.");
  const jid = await postJournal(q, v, {
    date: cleanDate(on, today()),
    memo: `Release retainage ${inv.invoice_no}`,
    sourceType: "retainage_release",
    sourceId: String(inv.id),
    lines: [
      { accountCode: "1100", debit: held, projectId: inv.project_id, customerId: inv.customer_id },
      { accountCode: "1150", credit: held, projectId: inv.project_id, customerId: inv.customer_id },
    ],
  });
  await q(`update acct_invoices set retainage_released = retainage, status = 'open' where id = $1 and shop_id = $2`, [inv.id, v.shopId]);
  return jid;
}

export async function receivePayment(
  q: Query,
  v: AcctViewer,
  input: { invoiceId: number; amount: number | string; receivedOn?: string; bankCode?: string; reference?: string },
): Promise<number> {
  needEdit(v);
  const inv = await invoiceRow(q, v, input.invoiceId);
  if (inv.status === "void") throw new AcctError("That invoice is void.");
  const open = toCents(inv.amount) - toCents(inv.retainage) + toCents(inv.retainage_released) - toCents(inv.paid);
  const amount = toCents(input.amount);
  if (amount <= 0) throw new AcctError("Enter the payment amount.");
  if (amount > open) throw new AcctError(`Payment is more than the ${fromCents(open)} due now.`);
  const bank = await bankAccount(q, v, input.bankCode ?? "1000");
  const on = cleanDate(input.receivedOn, today());
  const pay = await q<{ id: number }>(
    `insert into acct_invoice_payments (shop_id, invoice_id, received_on, amount, bank_account_id, reference, created_by)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [v.shopId, inv.id, on, fromCents(amount), bank, String(input.reference ?? "").slice(0, 60), v.userId],
  );
  const payId = pay[0].id;
  try {
    const jid = await postJournal(q, v, {
      date: on,
      memo: `Payment on ${inv.invoice_no}`,
      sourceType: "invoice_payment",
      sourceId: String(payId),
      lines: [
        { accountId: bank, debit: amount, customerId: inv.customer_id },
        { accountCode: "1100", credit: amount, projectId: inv.project_id, customerId: inv.customer_id },
      ],
    });
    await q(`update acct_invoice_payments set journal_id = $1 where id = $2`, [jid, payId]);
  } catch (err) {
    await q(`delete from acct_invoice_payments where id = $1 and journal_id is null`, [payId]);
    throw err;
  }
  await q(
    `update acct_invoices set paid = paid + $1,
       status = case when paid + $1 >= amount then 'paid' else 'open' end
     where id = $2 and shop_id = $3`,
    [fromCents(amount), inv.id, v.shopId],
  );
  return payId;
}

export async function listInvoices(q: Query, v: AcctViewer): Promise<Invoice[]> {
  const rows = await q<{
    id: number; customer_id: number; customer: string; project_id: number | null; job_number: string | null; invoice_no: string; kind: string;
    invoice_date: string; due_date: string; amount: string; retainage_pct: string; retainage: string; retainage_released: string; paid: string; status: string; memo: string;
  }>(
    `select i.id, i.customer_id, c.name as customer, i.project_id, p.number as job_number, i.invoice_no, i.kind, i.invoice_date::text,
            i.due_date::text, i.amount::text, i.retainage_pct::text, i.retainage::text, i.retainage_released::text, i.paid::text, i.status, i.memo
     from acct_invoices i join acct_customers c on c.id = i.customer_id left join projects p on p.id = i.project_id
     where i.shop_id = $1 order by i.status = 'open' desc, i.due_date, i.id desc limit 500`,
    [v.shopId],
  );
  return rows.map((r) => {
    const amountCents = toCents(r.amount);
    const retainageCents = toCents(r.retainage);
    const retainageReleasedCents = toCents(r.retainage_released);
    const paidCents = toCents(r.paid);
    return {
      id: r.id, customerId: r.customer_id, customer: r.customer, projectId: r.project_id, jobNumber: r.job_number ?? "",
      invoiceNo: r.invoice_no, kind: r.kind, invoiceDate: r.invoice_date, dueDate: r.due_date, amountCents,
      retainagePct: Number(r.retainage_pct), retainageCents, retainageReleasedCents, paidCents,
      openCents: r.status === "open" ? amountCents - retainageCents + retainageReleasedCents - paidCents : 0,
      status: r.status, memo: r.memo,
    };
  });
}

// ---------------------------------------------------------------- reports

export type AccountBalance = { id: number; code: string; name: string; type: string; subtype: string; debitCents: number; creditCents: number; balanceCents: number };

/** Trial balance. balanceCents is signed to the account's normal side (debit for assets/expenses). */
export async function trialBalance(q: Query, v: AcctViewer): Promise<AccountBalance[]> {
  await ensureChart(q, v.shopId);
  const rows = await q<{ id: number; code: string; name: string; type: string; subtype: string; d: string; c: string }>(
    `select a.id, a.code, a.name, a.type, a.subtype,
            coalesce(sum(l.debit), 0)::text as d, coalesce(sum(l.credit), 0)::text as c
     from acct_accounts a left join acct_journal_lines l on l.account_id = a.id and l.shop_id = $1
     where a.shop_id = $1 group by a.id order by a.code`,
    [v.shopId],
  );
  return rows.map((r) => {
    const d = toCents(r.d);
    const c = toCents(r.c);
    const debitNormal = r.type === "asset" || r.type === "expense";
    return { id: r.id, code: r.code, name: r.name, type: r.type, subtype: r.subtype, debitCents: d, creditCents: c, balanceCents: debitNormal ? d - c : c - d };
  });
}

export type Overview = {
  cashCents: number; arCents: number; retainageArCents: number; apCents: number; receiptsClearingCents: number;
  jobCostCents: number; overheadCents: number; revenueCents: number; netCents: number; unpostedReceipts: number; balanced: boolean;
};

export async function overview(q: Query, v: AcctViewer): Promise<Overview> {
  const tb = await trialBalance(q, v);
  const sum = (f: (a: AccountBalance) => boolean) => tb.filter(f).reduce((s, a) => s + a.balanceCents, 0);
  const users = await shopUserIds(q, v);
  const onlyApproved = (await receiptApprovalsOn(q, v.shopId)) ? "and approval_status = 'approved'" : "";
  const unposted = await q<{ n: number }>(
    `select (select count(*) from expense_items x where x.user_id = any($1::text[]) and x.amount > 0 ${onlyApproved}
              and not exists (select 1 from acct_journal j where j.shop_id = $2 and j.source_type = 'receipt' and j.source_id = 'x:' || x.id))
          + (select count(*) from account_items a where a.user_id = any($1::text[]) and a.amount > 0 ${onlyApproved}
              and not exists (select 1 from acct_journal j where j.shop_id = $2 and j.source_type = 'receipt' and j.source_id = 'a:' || a.id)) as n`,
    [users, v.shopId],
  );
  const totalD = tb.reduce((s, a) => s + a.debitCents, 0);
  const totalC = tb.reduce((s, a) => s + a.creditCents, 0);
  const jobCost = sum((a) => a.subtype === "job_cost");
  const overhead = sum((a) => a.subtype === "overhead");
  const revenue = sum((a) => a.type === "income");
  return {
    cashCents: sum((a) => a.subtype === "bank"),
    arCents: sum((a) => a.subtype === "ar"),
    retainageArCents: sum((a) => a.subtype === "retainage_ar"),
    apCents: sum((a) => a.subtype === "ap"),
    receiptsClearingCents: sum((a) => a.subtype === "receipts_clearing" || a.subtype === "reimburse"),
    jobCostCents: jobCost,
    overheadCents: overhead,
    revenueCents: revenue,
    netCents: revenue - sum((a) => a.type === "expense"),
    unpostedReceipts: Number(unposted[0]?.n ?? 0),
    balanced: totalD === totalC,
  };
}

export type JobCostLine = {
  lineId: number; date: string; accountCode: string; accountName: string; category: string; costCodeId: number | null; costCode: string;
  vendor: string; memo: string; amountCents: number; documentId: number | null; filename: string; expenseId: number | null;
  accountItemId: number | null; source: string;
};
export type JobSummary = { projectId: number; number: string; name: string; costCents: number; billedCents: number; receipts: number };

export async function jobSummaries(q: Query, v: AcctViewer): Promise<JobSummary[]> {
  const rows = await q<{ project_id: number; number: string; name: string; cost: string; billed: string; receipts: number }>(
    `select l.project_id, p.number, p.name,
            coalesce(sum(case when a.subtype = 'job_cost' then l.debit - l.credit else 0 end), 0)::text as cost,
            coalesce(sum(case when a.type = 'income' then l.credit - l.debit else 0 end), 0)::text as billed,
            count(distinct l.document_id) filter (where a.subtype = 'job_cost') as receipts
     from acct_journal_lines l join acct_accounts a on a.id = l.account_id join projects p on p.id = l.project_id
     where l.shop_id = $1 and l.project_id is not null
     group by l.project_id, p.number, p.name order by p.number desc`,
    [v.shopId],
  );
  return rows.map((r) => ({ projectId: r.project_id, number: r.number, name: r.name, costCents: toCents(r.cost), billedCents: toCents(r.billed), receipts: Number(r.receipts) }));
}

const COST_LINE_SELECT = `
  select l.id as line_id, j.entry_date::text as date, a.code, a.name as account_name, l.category, l.cost_code_id,
         coalesce(cc.code, '') as cost_code, coalesce(ve.name, '') as vendor, coalesce(nullif(l.memo, ''), j.memo) as memo,
         (l.debit - l.credit)::text as amount, l.document_id, coalesce(d.filename, '') as filename, j.source_type, j.source_id
  from acct_journal_lines l
  join acct_journal j on j.id = l.journal_id
  join acct_accounts a on a.id = l.account_id
  left join job_cost_codes cc on cc.id = l.cost_code_id
  left join acct_vendors ve on ve.id = l.vendor_id
  left join documents d on d.id = l.document_id`;

function mapCostLine(r: {
  line_id: number; date: string; code: string; account_name: string; category: string; cost_code_id: number | null; cost_code: string;
  vendor: string; memo: string; amount: string; document_id: number | null; filename: string; source_type: string; source_id: string;
}): JobCostLine {
  return {
    lineId: Number(r.line_id), date: r.date, accountCode: r.code, accountName: r.account_name, category: r.category,
    costCodeId: r.cost_code_id, costCode: r.cost_code, vendor: r.vendor, memo: r.memo, amountCents: toCents(r.amount),
    documentId: r.document_id, filename: r.filename,
    expenseId: r.source_type === "receipt" && r.source_id.startsWith("x:") ? Number(r.source_id.slice(2)) : null,
    accountItemId: r.source_type === "receipt" && r.source_id.startsWith("a:") ? Number(r.source_id.slice(2)) : null,
    source: r.source_type,
  };
}

export async function jobCostLines(q: Query, v: AcctViewer, projectId: number): Promise<JobCostLine[]> {
  const rows = await q<Parameters<typeof mapCostLine>[0]>(
    `${COST_LINE_SELECT}
     where l.shop_id = $1 and l.project_id = $2 and a.subtype = 'job_cost'
     order by j.entry_date desc, l.id desc limit 1000`,
    [v.shopId, projectId],
  );
  return rows.map(mapCostLine);
}

export async function overheadLines(q: Query, v: AcctViewer): Promise<JobCostLine[]> {
  const rows = await q<Parameters<typeof mapCostLine>[0]>(
    `${COST_LINE_SELECT}
     where l.shop_id = $1 and a.subtype = 'overhead'
     order by j.entry_date desc, l.id desc limit 1000`,
    [v.shopId],
  );
  return rows.map(mapCostLine);
}

export type JournalRow = {
  id: number; date: string; memo: string; source: string; postedBy: string;
  lines: { accountCode: string; accountName: string; debitCents: number; creditCents: number; jobNumber: string; costCode: string; category: string }[];
};

export async function listJournal(q: Query, v: AcctViewer, limit = 200): Promise<JournalRow[]> {
  const heads = await q<{ id: number; date: string; memo: string; source_type: string; posted_by: string }>(
    `select id, entry_date::text as date, memo, source_type, posted_by from acct_journal
     where shop_id = $1 order by entry_date desc, id desc limit $2`,
    [v.shopId, Math.max(1, Math.min(500, limit))],
  );
  if (!heads.length) return [];
  const lines = await q<{ journal_id: number; code: string; name: string; debit: string; credit: string; number: string | null; cost_code: string | null; category: string }>(
    `select l.journal_id, a.code, a.name, l.debit::text, l.credit::text, p.number, cc.code as cost_code, l.category
     from acct_journal_lines l join acct_accounts a on a.id = l.account_id
     left join projects p on p.id = l.project_id left join job_cost_codes cc on cc.id = l.cost_code_id
     where l.shop_id = $1 and l.journal_id = any($2::bigint[]) order by l.id`,
    [v.shopId, heads.map((h) => h.id)],
  );
  const by = new Map<number, JournalRow["lines"]>();
  for (const l of lines) {
    const list = by.get(Number(l.journal_id)) ?? [];
    list.push({ accountCode: l.code, accountName: l.name, debitCents: toCents(l.debit), creditCents: toCents(l.credit), jobNumber: l.number ?? "", costCode: l.cost_code ?? "", category: l.category });
    by.set(Number(l.journal_id), list);
  }
  return heads.map((h) => ({ id: Number(h.id), date: h.date, memo: h.memo, source: h.source_type, postedBy: h.posted_by, lines: by.get(Number(h.id)) ?? [] }));
}

/** May this viewer open this scanned document? It must belong to a shop user or be on the shop's ledger. */
export async function documentVisible(q: Query, v: AcctViewer, documentId: number): Promise<boolean> {
  const users = await shopUserIds(q, v);
  const rows = await q(
    `select 1 from documents d where d.id = $1 and (d.user_id = any($2::text[])
       or exists (select 1 from acct_journal_lines l where l.shop_id = $3 and l.document_id = d.id))`,
    [documentId, users, v.shopId],
  );
  return Boolean(rows[0]);
}

// ---------------------------------------------------------------- schema

/** Split the migration into statements, keeping $f$ ... $f$ function bodies whole. */
export function splitSql(text: string): string[] {
  const out: string[] = [];
  let buf = "";
  let inBody = false;
  for (const line of text.split("\n")) {
    if (/^\s*--/.test(line) && !inBody) continue;
    buf += `${line}\n`;
    const marks = line.match(/\$f\$/g)?.length ?? 0;
    if (marks % 2 === 1) inBody = !inBody;
    if (!inBody && /;\s*$/.test(line)) {
      out.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}


/**
 * Request handlers never create tables. `crok migrate` / `crok update` apply
 * `migrations/*.sql` before the new version starts. `env` is unused and kept so
 * callers and tests can pass the process environment.
 */
export function schemaRunAllowed(_env: Record<string, string | undefined>): boolean {
  return false;
}

export const TABLES_NOT_READY = "Accounting tables are not ready yet. Run crok migrate, then reload.";
