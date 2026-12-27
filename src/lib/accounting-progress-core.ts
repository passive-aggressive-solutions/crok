import {
  AcctError,
  ensureChart,
  fromCents,
  needEdit,
  projectInShop,
  retainageOf,
  toCents,
  type AcctViewer,
  type Query,
} from "./accounting-core.ts";
import { createTaxedInvoice } from "./accounting-tax-core.ts";

/**
 * Progress billing: a schedule of values (SOV) per job, built from the estimate's sections, and
 * pay applications against it. AIA G702 (summary) and G703 (continuation sheet) are one invoice
 * template among several; each customer can have its own template.
 */

export type TemplateFormat = "g702" | "simple" | "detailed";
export type InvoiceTemplate = { id: number; name: string; format: TemplateFormat; showRetainage: boolean; showPrevious: boolean; footer: string; isDefault: boolean };

const SEED_TEMPLATES: [string, TemplateFormat, boolean][] = [
  ["AIA G702/G703", "g702", true],
  ["Simple progress invoice", "simple", false],
  ["Detailed progress invoice", "detailed", false],
];

export async function ensureTemplates(q: Query, shopId: string): Promise<void> {
  const any = await q(`select 1 from acct_invoice_templates where shop_id = $1 limit 1`, [shopId]);
  if (any[0]) return;
  for (const [name, format, def] of SEED_TEMPLATES) {
    await q(
      `insert into acct_invoice_templates (shop_id, name, format, is_default) values ($1, $2, $3, $4)
       on conflict do nothing`,
      [shopId, name, format, def],
    );
  }
}

export async function listTemplates(q: Query, v: AcctViewer): Promise<InvoiceTemplate[]> {
  await ensureTemplates(q, v.shopId);
  const rows = await q<{ id: number; name: string; format: TemplateFormat; show_retainage: boolean; show_previous: boolean; footer: string; is_default: boolean }>(
    `select id, name, format, show_retainage, show_previous, footer, is_default from acct_invoice_templates where shop_id = $1 order by is_default desc, name`,
    [v.shopId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, format: r.format, showRetainage: r.show_retainage, showPrevious: r.show_previous, footer: r.footer, isDefault: r.is_default }));
}

export type TemplateInput = { id?: number; name: string; format: TemplateFormat; showRetainage?: boolean; showPrevious?: boolean; footer?: string; isDefault?: boolean };

export async function saveTemplate(q: Query, v: AcctViewer, t: TemplateInput): Promise<number> {
  needEdit(v);
  await ensureTemplates(q, v.shopId);
  const name = String(t.name ?? "").trim().slice(0, 80);
  if (!name) throw new AcctError("Name the template.");
  if (!["g702", "simple", "detailed"].includes(t.format)) throw new AcctError("Pick a template format.");
  const footer = String(t.footer ?? "").slice(0, 1000);
  let id = t.id ?? 0;
  if (id) {
    const r = await q<{ id: number }>(
      `update acct_invoice_templates set name = $3, format = $4, show_retainage = $5, show_previous = $6, footer = $7
       where id = $1 and shop_id = $2 returning id`,
      [id, v.shopId, name, t.format, t.showRetainage ?? true, t.showPrevious ?? true, footer],
    );
    if (!r[0]) throw new AcctError("Template not found.");
  } else {
    const dupe = await q(`select 1 from acct_invoice_templates where shop_id = $1 and lower(name) = lower($2)`, [v.shopId, name]);
    if (dupe[0]) throw new AcctError(`A template named ${name} already exists.`);
    id = (await q<{ id: number }>(
      `insert into acct_invoice_templates (shop_id, name, format, show_retainage, show_previous, footer) values ($1, $2, $3, $4, $5, $6) returning id`,
      [v.shopId, name, t.format, t.showRetainage ?? true, t.showPrevious ?? true, footer],
    ))[0].id;
  }
  if (t.isDefault) {
    await q(`update acct_invoice_templates set is_default = (id = $2) where shop_id = $1`, [v.shopId, id]);
  }
  return id;
}

/** Give a customer its own invoice template (null = the shop default). */
export async function setCustomerTemplate(q: Query, v: AcctViewer, customerId: number, templateId: number | null): Promise<void> {
  needEdit(v);
  if (templateId) {
    const ok = await q(`select 1 from acct_invoice_templates where id = $1 and shop_id = $2`, [templateId, v.shopId]);
    if (!ok[0]) throw new AcctError("Template not found.");
  }
  const r = await q<{ id: number }>(`update acct_customers set template_id = $3 where id = $1 and shop_id = $2 returning id`, [customerId, v.shopId, templateId]);
  if (!r[0]) throw new AcctError("Customer not found.");
}

export async function templateFor(q: Query, v: AcctViewer, customerId: number): Promise<InvoiceTemplate> {
  const all = await listTemplates(q, v);
  const c = (await q<{ template_id: number | null }>(`select template_id from acct_customers where id = $1 and shop_id = $2`, [customerId, v.shopId]))[0];
  return all.find((t) => t.id === c?.template_id) ?? all.find((t) => t.isDefault) ?? all[0];
}

/* ---------- schedule of values ---------- */

/**
 * Turn estimate sections into SOV lines, marked up by the job's overhead and profit. Rounded to
 * the cent so the lines add up exactly to the marked-up total (largest remainder).
 */
export function sovFromSections(sections: { section: string; cost: number }[], overheadPct: number, profitPct: number): { description: string; cents: number }[] {
  const factor = (1 + (overheadPct || 0)) * (1 + (profitPct || 0));
  const raw = sections.filter((s) => s.cost > 0).map((s) => ({ description: s.section || "Work", exact: s.cost * 100 * factor }));
  const total = Math.round(raw.reduce((a, r) => a + r.exact, 0));
  const out = raw.map((r) => ({ description: r.description, cents: Math.floor(r.exact), rem: r.exact - Math.floor(r.exact) }));
  let short = total - out.reduce((a, r) => a + r.cents, 0);
  for (const r of [...out].sort((a, b) => b.rem - a.rem)) {
    if (short <= 0) break;
    r.cents += 1;
    short -= 1;
  }
  return out.map(({ description, cents }) => ({ description, cents }));
}

export type SovLine = {
  id: number; lineNo: number; description: string; source: string; scheduledCents: number;
  previousCents: number; balanceCents: number;
};

async function billedLines(q: Query, v: AcctViewer, projectId: number): Promise<number> {
  const r = await q<{ n: number }>(
    `select count(*)::int as n from acct_progress_lines pl join acct_sov s on s.id = pl.sov_id
     join acct_invoices i on i.id = pl.invoice_id
     where s.shop_id = $1 and s.project_id = $2 and i.status <> 'void'`,
    [v.shopId, projectId],
  );
  return r[0]?.n ?? 0;
}

/** Build (or rebuild, while nothing is billed) the job's SOV from its estimate and approved change orders. */
export async function buildSov(q: Query, v: AcctViewer, projectId: number): Promise<number> {
  needEdit(v);
  await projectInShop(q, v, projectId);
  if (await billedLines(q, v, projectId)) throw new AcctError("This job already has pay applications; add lines instead of rebuilding.");
  const p = (await q<{ overhead_pct: number; profit_pct: number }>(`select overhead_pct, profit_pct from projects where id = $1`, [projectId]))[0];
  const secs = await q<{ section: string; cost: number }>(
    `select section, sum(qty * unit_cost)::float8 as cost from line_items where project_id = $1
     group by section order by min(sort_order), section`,
    [projectId],
  );
  const lines = sovFromSections(secs.map((s) => ({ section: s.section, cost: Number(s.cost) })), Number(p?.overhead_pct ?? 0), Number(p?.profit_pct ?? 0));
  const cos = await q<{ number: string; title: string; amount: number }>(
    `select number, title, amount from change_orders where project_id = $1 and status = 'approved' order by created_at, id`,
    [projectId],
  );
  await q(`delete from acct_sov where shop_id = $1 and project_id = $2`, [v.shopId, projectId]);
  let n = 0;
  for (const l of lines) {
    n += 1;
    await q(`insert into acct_sov (shop_id, project_id, line_no, description, scheduled, source) values ($1, $2, $3, $4, $5, 'estimate')`,
      [v.shopId, projectId, n, l.description.slice(0, 200), fromCents(l.cents)]);
  }
  for (const c of cos) {
    n += 1;
    await q(`insert into acct_sov (shop_id, project_id, line_no, description, scheduled, source, source_ref) values ($1, $2, $3, $4, $5, 'change_order', $6)`,
      [v.shopId, projectId, n, `${c.number ? c.number + " " : ""}${c.title}`.slice(0, 200), fromCents(Math.round(Number(c.amount) * 100)), c.number ?? ""]);
  }
  return n;
}

/** Add a line (manual or a change order approved after billing started). */
export async function addSovLine(q: Query, v: AcctViewer, projectId: number, line: { description: string; amount: number | string; source?: "manual" | "change_order" }): Promise<number> {
  needEdit(v);
  await projectInShop(q, v, projectId);
  const description = String(line.description ?? "").trim().slice(0, 200);
  if (!description) throw new AcctError("Describe the line.");
  const cents = toCents(line.amount);
  const n = ((await q<{ n: number }>(`select coalesce(max(line_no), 0) + 1 as n from acct_sov where shop_id = $1 and project_id = $2`, [v.shopId, projectId]))[0]?.n) ?? 1;
  return (await q<{ id: number }>(
    `insert into acct_sov (shop_id, project_id, line_no, description, scheduled, source) values ($1, $2, $3, $4, $5, $6) returning id`,
    [v.shopId, projectId, n, description, fromCents(cents), line.source === "change_order" ? "change_order" : "manual"],
  ))[0].id;
}

export async function getSov(q: Query, v: AcctViewer, projectId: number): Promise<SovLine[]> {
  await projectInShop(q, v, projectId);
  const rows = await q<{ id: number; line_no: number; description: string; source: string; scheduled: string; prev: string }>(
    `select s.id, s.line_no, s.description, s.source, s.scheduled::text,
            coalesce((select sum(pl.work_this + pl.stored_this) from acct_progress_lines pl join acct_invoices i on i.id = pl.invoice_id
                      where pl.sov_id = s.id and i.status <> 'void'), 0)::text as prev
     from acct_sov s where s.shop_id = $1 and s.project_id = $2 order by s.line_no`,
    [v.shopId, projectId],
  );
  return rows.map((r) => {
    const scheduledCents = toCents(r.scheduled);
    const previousCents = toCents(r.prev);
    return { id: r.id, lineNo: r.line_no, description: r.description, source: r.source, scheduledCents, previousCents, balanceCents: scheduledCents - previousCents };
  });
}

/* ---------- G702 math ---------- */

export type G702 = {
  originalCents: number; changeOrderCents: number; contractSumCents: number; completedStoredCents: number;
  retainageCents: number; earnedLessRetainageCents: number; previousCertificatesCents: number;
  currentDueCents: number; balanceToFinishCents: number; percentComplete: number;
};

/**
 * AIA G702 lines 1-9. Retainage (line 5) is what the applications actually withheld, so line 8
 * (current payment due) equals this application's amount less its retainage, as posted.
 */
export function g702Summary(input: {
  originalCents: number; changeOrderCents: number; completedStoredCents: number;
  retainageHeldCents: number; previousCertificatesCents: number;
}): G702 {
  const contractSumCents = input.originalCents + input.changeOrderCents;
  const earned = input.completedStoredCents - input.retainageHeldCents;
  return {
    originalCents: input.originalCents,
    changeOrderCents: input.changeOrderCents,
    contractSumCents,
    completedStoredCents: input.completedStoredCents,
    retainageCents: input.retainageHeldCents,
    earnedLessRetainageCents: earned,
    previousCertificatesCents: input.previousCertificatesCents,
    currentDueCents: earned - input.previousCertificatesCents,
    balanceToFinishCents: contractSumCents - earned,
    percentComplete: contractSumCents ? Math.round((input.completedStoredCents / contractSumCents) * 10000) / 100 : 0,
  };
}

/* ---------- pay applications ---------- */

export type ProgressInput = {
  projectId: number;
  periodTo: string;
  invoiceDate?: string;
  retainagePct?: number | string;
  /** Installed materials inside "work completed" this period. Stored materials always count as materials. */
  materialsInWork?: number | string;
  lines: { sovId: number; work: number | string; stored?: number | string }[];
};

export async function createProgressBilling(q: Query, v: AcctViewer, input: ProgressInput): Promise<number> {
  needEdit(v);
  await ensureChart(q, v.shopId);
  const sov = await getSov(q, v, input.projectId);
  const byId = new Map(sov.map((s) => [s.id, s]));
  const lines = (input.lines ?? []).map((l) => {
    const s = byId.get(l.sovId);
    if (!s) throw new AcctError("That line is not on this job's schedule of values.");
    const work = toCents(l.work || 0);
    const stored = toCents(l.stored || 0);
    if (work < 0 || stored < 0) throw new AcctError("Amounts can't be negative.");
    if (work + stored > s.balanceCents) throw new AcctError(`Line ${s.lineNo} would bill more than its scheduled value.`);
    return { sovId: s.id, work, stored };
  }).filter((l) => l.work + l.stored > 0);
  const total = lines.reduce((a, l) => a + l.work + l.stored, 0);
  if (total <= 0) throw new AcctError("Enter the work completed this period.");
  // Sales tax: materials presently stored are materials, plus any installed materials in the work.
  const storedCents = lines.reduce((a, l) => a + l.stored, 0);
  const inWork = input.materialsInWork === undefined || input.materialsInWork === "" ? null : toCents(input.materialsInWork);
  if (inWork !== null && (inWork < 0 || inWork > total - storedCents)) throw new AcctError("Installed materials can't be more than the work this period.");
  const materialsBase = inWork === null && storedCents === 0 ? undefined : fromCents(storedCents + (inWork ?? 0));
  const p = (await q<{ name: string; client: string }>(`select name, client from projects where id = $1`, [input.projectId]))[0];
  const appNo = ((await q<{ n: number }>(
    `select coalesce(max(application_no), 0) + 1 as n from acct_invoices where shop_id = $1 and project_id = $2 and kind = 'progress' and status <> 'void'`,
    [v.shopId, input.projectId],
  ))[0]?.n) ?? 1;
  const id = await createTaxedInvoice(q, v, {
    customerName: (p?.client || p?.name || "Customer").trim(),
    projectId: input.projectId,
    kind: "progress",
    invoiceDate: input.invoiceDate || input.periodTo,
    amount: fromCents(total),
    retainagePct: input.retainagePct,
    materialsBase,
    memo: `Pay application ${appNo} (period to ${input.periodTo})`,
  });
  const inv = (await q<{ customer_id: number }>(`select customer_id from acct_invoices where id = $1`, [id]))[0];
  const tpl = await templateFor(q, v, inv.customer_id);
  await q(`update acct_invoices set application_no = $2, period_to = $3, template_id = $4 where id = $1`, [id, appNo, input.periodTo, tpl.id]);
  for (const l of lines) {
    await q(`insert into acct_progress_lines (shop_id, invoice_id, sov_id, work_this, stored_this) values ($1, $2, $3, $4, $5)`,
      [v.shopId, id, l.sovId, fromCents(l.work), fromCents(l.stored)]);
  }
  return id;
}

export type G703Row = {
  lineNo: number; description: string; scheduledCents: number; previousCents: number; workCents: number; storedCents: number;
  totalCents: number; percent: number; balanceCents: number; retainageCents: number;
};

export type ProgressDocument = {
  invoiceId: number; invoiceNo: string; applicationNo: number; periodTo: string; invoiceDate: string;
  customer: string; project: string; jobNumber: string; template: InvoiceTemplate; retainagePct: number;
  /** Work billed this period (before tax), and sales tax on it (due on top of G702 line 8). */
  amountCents: number; taxCents: number; retainageThisCents: number; g702: G702; rows: G703Row[];
};

/** Everything needed to print a pay application in its customer's template. */
export async function progressDocument(q: Query, v: AcctViewer, invoiceId: number): Promise<ProgressDocument> {
  const inv = (await q<{ id: number; invoice_no: string; application_no: number | null; period_to: string | null; invoice_date: string; customer_id: number; customer: string;
    project_id: number; project: string; number: string; template_id: number | null; retainage_pct: string; amount: string; retainage: string; tax: string }>(
    `select i.id, i.invoice_no, i.application_no, i.period_to::text, i.invoice_date::text, i.customer_id, c.name as customer,
            i.project_id, p.name as project, p.number, i.template_id, i.retainage_pct::text, i.amount::text, i.retainage::text, i.tax::text
     from acct_invoices i join acct_customers c on c.id = i.customer_id left join projects p on p.id = i.project_id
     where i.id = $1 and i.shop_id = $2 and i.kind = 'progress'`,
    [invoiceId, v.shopId],
  ))[0];
  if (!inv || !inv.application_no) throw new AcctError("Pay application not found.");
  const all = await listTemplates(q, v);
  const template = all.find((t) => t.id === inv.template_id) ?? (await templateFor(q, v, inv.customer_id));
  const rows = await q<{ line_no: number; description: string; source: string; scheduled: string; prev: string; work: string; stored: string}>(
    `select s.line_no, s.description, s.source, s.scheduled::text,
            coalesce((select sum(pl.work_this + pl.stored_this) from acct_progress_lines pl join acct_invoices i2 on i2.id = pl.invoice_id
                      where pl.sov_id = s.id and i2.status <> 'void' and i2.application_no < $3), 0)::text as prev,
            coalesce((select sum(work_this) from acct_progress_lines where sov_id = s.id and invoice_id = $4), 0)::text as work,
            coalesce((select sum(stored_this) from acct_progress_lines where sov_id = s.id and invoice_id = $4), 0)::text as stored
     from acct_sov s where s.shop_id = $1 and s.project_id = $2 order by s.line_no`,
    [v.shopId, inv.project_id, inv.application_no, invoiceId],
  );
  const pct = Number(inv.retainage_pct);
  const g703: G703Row[] = rows.map((r) => {
    const scheduledCents = toCents(r.scheduled);
    const previousCents = toCents(r.prev);
    const workCents = toCents(r.work);
    const storedCents = toCents(r.stored);
    const totalCents = previousCents + workCents + storedCents;
    return {
      lineNo: r.line_no, description: r.description, scheduledCents, previousCents, workCents, storedCents, totalCents,
      percent: scheduledCents ? Math.round((totalCents / scheduledCents) * 10000) / 100 : 0,
      balanceCents: scheduledCents - totalCents,
      retainageCents: retainageOf(totalCents, pct),
    };
  });
  const prior = (await q<{ net: string; held: string }>(
    `select coalesce(sum(amount - tax - retainage), 0)::text as net, coalesce(sum(retainage), 0)::text as held from acct_invoices
     where shop_id = $1 and project_id = $2 and kind = 'progress' and status <> 'void' and application_no < $3`,
    [v.shopId, inv.project_id, inv.application_no],
  ))[0];
  const original = g703.filter((_, i) => rows[i].source !== "change_order").reduce((a, r) => a + r.scheduledCents, 0);
  const changes = g703.filter((_, i) => rows[i].source === "change_order").reduce((a, r) => a + r.scheduledCents, 0);
  const retainageThisCents = toCents(inv.retainage);
  const g702 = g702Summary({
    originalCents: original,
    changeOrderCents: changes,
    completedStoredCents: g703.reduce((a, r) => a + r.totalCents, 0),
    retainageHeldCents: toCents(prior?.held ?? 0) + retainageThisCents,
    previousCertificatesCents: toCents(prior?.net ?? 0),
  });
  return {
    invoiceId: inv.id, invoiceNo: inv.invoice_no, applicationNo: inv.application_no, periodTo: inv.period_to ?? "", invoiceDate: inv.invoice_date,
    customer: inv.customer, project: inv.project ?? "", jobNumber: inv.number ?? "", template, retainagePct: pct,
    amountCents: toCents(inv.amount) - toCents(inv.tax), taxCents: toCents(inv.tax), retainageThisCents, g702, rows: g703,
  };
}

export type PayApp = { invoiceId: number; invoiceNo: string; applicationNo: number; periodTo: string; amountCents: number; retainageCents: number; status: string };

export async function listPayApps(q: Query, v: AcctViewer, projectId: number): Promise<PayApp[]> {
  await projectInShop(q, v, projectId);
  const rows = await q<{ id: number; invoice_no: string; application_no: number; period_to: string | null; amount: string; retainage: string; status: string }>(
    `select id, invoice_no, application_no, period_to::text, amount::text, retainage::text, status from acct_invoices
     where shop_id = $1 and project_id = $2 and kind = 'progress' and application_no is not null order by application_no`,
    [v.shopId, projectId],
  );
  return rows.map((r) => ({ invoiceId: r.id, invoiceNo: r.invoice_no, applicationNo: r.application_no, periodTo: r.period_to ?? "", amountCents: toCents(r.amount), retainageCents: toCents(r.retainage), status: r.status }));
}
