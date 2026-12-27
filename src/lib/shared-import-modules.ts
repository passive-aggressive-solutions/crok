/**
 * What each shared import does to a row: check it, then write it.
 * The batch commit wraps every write in one transaction.
 */
import { createHash } from "node:crypto";
import { ACCEPTED_ESTIMATE_LOCK, PUBLISHED_REVISION_LOCK, assertProposalEditable } from "./accepted-estimate-lock.ts";
import { ASSEMBLY_ROLLUP_SQL } from "./assembly-rollup.ts";
import { zeroCostProblem } from "./estimate-line-guard.ts";
import { neutralizeFormula } from "./csv-safe.ts";
import type { Query } from "./accounting-core.ts";
import { parseDate, parseMoney } from "./accounting-import-core.ts";
import type { Sql } from "./db.ts";
import { putModuleFile } from "./module-volume.ts";
import { partOfficeForInsert } from "./part-office.ts";
import { resumeStorageReady, seal } from "./recruit-file-crypto.ts";
import { WEEK_STRAIGHT_CAP, isWeekend, roundHours } from "./time-week.ts";
import { readShopTime, weekStartOf } from "./time-shop.ts";
import {
  COST_CODE_RE,
  ImportError,
  type ImportActor,
  type ImportOptions,
  type SharedFormat,
  type SharedKind,
} from "./shared-import-meta.ts";

export type RowAction = "create" | "skip" | "error" | "flag";

/** JSON the import screen can send back. No `unknown`. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type CheckedRow = {
  rowNo: number;
  values: Record<string, string>;
  parsed: { [key: string]: JsonValue };
  errors: string[];
  action: RowAction;
  note: string;
};

export type Written = { table: string; ids: string[]; extras?: { table: string; ids: string[] }[] };

export type WriteCtx = { batchId: number; assemblies?: Map<string, number>; companies?: Map<string, string> };

type HourBit = { workDate: string; hours: number; pay: string };

/**
 * Weekend hours stay straight time until the week reaches 40, then overtime.
 * A row already marked OT stays OT and does not fill the 40. Existing hours
 * in an open week are counted first.
 */
export function assignStraightUntil40(
  existing: HourBit[],
  incoming: HourBit[],
  cap = WEEK_STRAIGHT_CAP,
  opts?: { weekendOt?: boolean },
): { straight: number; ot: number }[] {
  const weekendAsOt = opts?.weekendOt === true;
  let used = 0;
  const take = (bit: HourBit) => {
    const hours = roundHours(bit.hours);
    if (bit.pay === "ot" || (weekendAsOt && isWeekend(bit.workDate))) return { straight: 0, ot: hours };
    const room = Math.max(0, cap - used);
    const straight = roundHours(Math.min(hours, room));
    used = roundHours(used + straight);
    return { straight, ot: roundHours(hours - straight) };
  };
  for (const bit of existing) take(bit);
  return incoming.map(take);
}

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The label inside =HYPERLINK("url","label"). A bare URL is not a Customer:Job. */
function displayText(raw: string): string {
  let value = raw.trim();
  if (value.startsWith("'=")) value = value.slice(1);
  const link = /^=HYPERLINK\(\s*"((?:[^"]|"")*)"\s*(?:,\s*"((?:[^"]|"")*)"\s*)?\)$/i.exec(value);
  if (!link) return value;
  const label = (link[2] ?? "").replace(/""/g, '"').trim();
  if (label) return label;
  return (link[1] ?? "").replace(/""/g, '"').trim();
}

/**
 * QuickBooks Customer:Job, such as "Bluegrass Builders:Hamburg Pavilion".
 * "Attn:" and "http:" are not that shape.
 */
export function qboSubCustomer(raw: string): { parent: string; job: string } | null {
  const value = displayText(raw).trim();
  if (!value || value.startsWith("=") || /hyperlink/i.test(value) || value.includes("://")) return null;
  if (/\battn\s*:/i.test(value)) return null;
  const colon = value.indexOf(":");
  if (colon <= 0) return null;
  const parent = value.slice(0, colon).trim();
  const job = value.slice(colon + 1).trim();
  if (!parent || !job) return null;
  if (/^(https?|mailto|ftp|file|data)$/i.test(parent)) return null;
  if (/[="]/.test(parent) || /[="]/.test(job)) return null;
  if (!/[A-Za-z]/.test(parent) || !/[A-Za-z0-9]/.test(job)) return null;
  return { parent: parent.slice(0, 200), job: job.slice(0, 200) };
}

function jobYear(number: string): number {
  const full = /^(\d+)-(\d{4})$/.exec(number.trim());
  if (full) return Number(full[2]);
  const yy = /^(\d{2})-(\d+)$/.exec(number.trim());
  if (yy) return 2000 + Number(yy[1]);
  return new Date().getUTCFullYear();
}

function num(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const hm = /^(\d+):(\d{2})$/.exec(s);
  if (hm) return roundHours(Number(hm[1]) + Number(hm[2]) / 60);
  const n = Number(s.replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function dollars(raw: string): number | null {
  const cents = parseMoney(raw);
  if (cents === null || Number.isNaN(cents)) return cents === null ? null : Number.NaN;
  return cents / 100;
}

function finish(errors: string[], skip: string, flag: string): Pick<CheckedRow, "errors" | "action" | "note"> {
  if (errors.length) return { errors, action: "error", note: "" };
  if (skip) return { errors, action: "skip", note: skip };
  if (flag) return { errors, action: "flag", note: flag };
  return { errors, action: "create", note: "" };
}

function oppStage(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (!s || s === "lead" || s === "prospect" || s === "new") return s ? "lead" : "lead";
  if (["quoted", "quote", "bid", "proposal"].includes(s)) return "quoted";
  if (s === "won" || s === "closed won") return "won";
  if (s === "lost" || s === "closed lost") return "lost";
  return "";
}

const ROLES = new Set(["estimator", "admin", "viewer", "chief_estimator", "it", "it_admin", "project_manager", "technician", "supervisor"]);

function roleSlug(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, "_");
}

async function shopPartIds(q: Query, actor: ImportActor, pns: string[]): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  if (!pns.length) return found;
  const rows = await q<{ id: number; part_number: string }>(
    `select id, part_number from parts
     where lower(part_number) = any($1::text[])
       and (user_id = $2 or user_id = $3 or user_id in (select user_id from employees where shop_id = $2 and user_id is not null))`,
    [pns.map((p) => p.toLowerCase()), actor.shopId, actor.userId],
  );
  for (const r of rows) found.set(r.part_number.toLowerCase(), Number(r.id));
  return found;
}

export async function checkRows(
  q: Query,
  actor: ImportActor,
  kind: SharedKind,
  raws: { rowNo: number; cells: string[] }[],
  mapping: Record<string, number | null>,
  options: ImportOptions,
): Promise<CheckedRow[]> {
  const val = (cells: string[], key: string) => {
    const i = mapping[key];
    return typeof i === "number" ? String(cells[i] ?? "").trim() : "";
  };
  const valuesOf = (cells: string[], keys: string[]) => {
    const values: Record<string, string> = {};
    for (const key of keys) values[key] = neutralizeFormula(val(cells, key));
    return values;
  };

  if (kind === "crm_companies") return checkCompanies(q, actor, raws, valuesOf);
  if (kind === "crm_contacts") return checkContacts(q, actor, raws, valuesOf);
  if (kind === "crm_opportunities") return checkOpps(q, actor, raws, valuesOf);
  if (kind === "jobs") return checkJobs(q, actor, raws, valuesOf);
  if (kind === "cost_codes") return checkCodes(q, actor, raws, valuesOf, options);
  if (kind === "employees") return checkEmployees(q, actor, raws, valuesOf);
  if (kind === "items") return checkItems(q, actor, raws, valuesOf);
  if (kind === "estimate_lines" || kind === "takeoff_lines") return checkLines(q, actor, kind, raws, valuesOf, options);
  if (kind === "candidates") return checkCandidates(q, actor, raws, valuesOf, options);
  if (kind === "expenses") return checkExpenses(q, actor, raws, valuesOf, options);
  if (kind === "bom") return checkBom(q, actor, raws, valuesOf);
  return checkTime(q, actor, raws, valuesOf);
}

async function checkCompanies(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const crm = await q<{ id: string; name: string }>(`select id::text, name from crm_accounts where shop_id = $1`, [actor.shopId]);
  const acct = await q<{ id: number; name: string; crm_account_id: string | null }>(
    `select id, name, crm_account_id::text from acct_customers where shop_id = $1`,
    [actor.shopId],
  );
  const crmNames = new Set(crm.map((r) => r.name.toLowerCase()));
  const customers = new Map(acct.map((r) => [r.name.toLowerCase(), r]));
  const seen = new Set<string>();
  const jobParents = new Set<string>();
  const haveJobs = new Set(
    (await q<{ number: string; year: number }>(`select number, year from field_jobs where shop_id = $1`, [actor.shopId])).map(
      (r) => `${Number(r.year)}|${r.number.toLowerCase()}`,
    ),
  );
  const seenJobs = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["name", "phone", "website", "address", "notes"]);
    const errors: string[] = [];
    const shown = displayText(values.name).slice(0, 200);
    const sub = qboSubCustomer(shown);
    const parent = sub ? sub.parent : shown;
    const jobName = sub ? sub.job : "";
    if (!parent) errors.push("Company is required.");
    const key = parent.toLowerCase();
    let skip = "";
    let skipCompany = false;
    let skipJob = false;
    if (jobName) {
      const jkey = `${jobYear(jobName.slice(0, 40))}|${jobName.slice(0, 40).toLowerCase()}`;
      if (haveJobs.has(jkey) || seenJobs.has(jkey)) skipJob = true;
      else seenJobs.add(jkey);
    }
    const parsed: { [key: string]: JsonValue } = { ...values, name: parent, jobName: skipJob ? "" : jobName, skipCompany: false };
    if (parent && !jobName && seen.has(key)) {
      if (jobParents.has(key)) skip = "Already in this file.";
      else errors.push("Company listed twice.");
    }
    if (parent && jobName && (seen.has(key) || crmNames.has(key))) skipCompany = true;
    if (parent && !skip && !errors.length) {
      if (jobName) jobParents.add(key);
      seen.add(key);
    }
    parsed.skipCompany = skipCompany;
    if (!jobName && parent && crmNames.has(key)) skip = "Already in CRM.";
    else if (!skipCompany && parent && customers.has(key)) {
      const c = customers.get(key)!;
      if (c.crm_account_id) skip = jobName ? skip : "Already linked to an accounting customer.";
      else if (!jobName || !crmNames.has(key)) parsed.linkCustomerId = c.id;
    }
    if (jobName && crmNames.has(key)) skipCompany = true;
    parsed.skipCompany = skipCompany;
    if (skipCompany && skipJob && !errors.length) skip = "Already imported.";
    else if (skipCompany && !errors.length) skip = "";
    return { rowNo, values: { ...values, name: parent }, parsed, ...finish(errors, skip, "") };
  });
}

async function checkContacts(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const accounts = await q<{ id: string; name: string }>(`select id::text, name from crm_accounts where shop_id = $1`, [actor.shopId]);
  const byName = new Map(accounts.map((a) => [a.name.toLowerCase(), a.id]));
  const existing = await q<{ account_id: string; name: string; email: string }>(
    `select account_id::text, name, email from crm_contacts where shop_id = $1`,
    [actor.shopId],
  );
  const have = new Set(existing.map((r) => `${r.account_id}|${(r.email || r.name).toLowerCase()}`));
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["company", "name", "email", "phone", "title"]);
    const errors: string[] = [];
    const sub = qboSubCustomer(values.company);
    if (sub && !values.name.trim()) {
      values.company = sub.parent;
      return {
        rowNo,
        values,
        parsed: { ...values, accountId: byName.get(sub.parent.toLowerCase()) ?? "", name: "" },
        ...finish([], `${sub.job} is a job under ${sub.parent}, not a contact.`, ""),
      };
    }
    if (sub) values.company = sub.parent;
    else values.company = displayText(values.company);
    values.name = displayText(values.name);
    if (!values.company) errors.push("Company is required.");
    if (!values.name) errors.push("Name is required.");
    const accountId = byName.get(values.company.toLowerCase()) ?? "";
    if (values.company && !accountId) errors.push(`Company ${values.company} is not in CRM yet. Import companies first.`);
    const key = accountId ? `${accountId}|${(values.email || values.name).toLowerCase()}` : "";
    let skip = "";
    if (key && (have.has(key) || seen.has(key))) skip = "Already a contact on that company.";
    if (key) seen.add(key);
    return { rowNo, values, parsed: { ...values, accountId, name: values.name.slice(0, 200) }, ...finish(errors, errors.length ? "" : skip, "") };
  });
}

async function checkOpps(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const accounts = await q<{ id: string; name: string }>(`select id::text, name from crm_accounts where shop_id = $1`, [actor.shopId]);
  const byName = new Map(accounts.map((a) => [a.name.toLowerCase(), a.id]));
  const existing = await q<{ account_id: string; name: string }>(`select account_id::text, name from crm_opportunities where shop_id = $1`, [actor.shopId]);
  const have = new Set(existing.map((r) => `${r.account_id}|${r.name.toLowerCase()}`));
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["company", "name", "stage", "amount", "close"]);
    const errors: string[] = [];
    if (!values.company) errors.push("Company is required.");
    if (!values.name) errors.push("Opportunity is required.");
    const accountId = byName.get(values.company.toLowerCase()) ?? "";
    if (values.company && !accountId) errors.push(`Company ${values.company} is not in CRM yet.`);
    const stage = oppStage(values.stage);
    if (values.stage && !stage) errors.push("Stage must be lead, quoted, won or lost.");
    const amount = values.amount ? dollars(values.amount) : 0;
    if (amount !== null && (Number.isNaN(amount) || amount < 0)) errors.push("Amount is not a number.");
    const close = values.close ? parseDate(values.close) : null;
    if (values.close && !close) errors.push("Close date is not a date.");
    const key = accountId ? `${accountId}|${values.name.toLowerCase()}` : "";
    let skip = "";
    if (key && (have.has(key) || seen.has(key))) skip = "Already an opportunity on that company.";
    if (key) seen.add(key);
    return {
      rowNo, values,
      parsed: { ...values, accountId, stage: stage || "lead", amount: amount ?? 0, close: close || null, name: values.name.slice(0, 200) },
      ...finish(errors, errors.length ? "" : skip, ""),
    };
  });
}

async function checkJobs(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const have = new Set(
    (await q<{ number: string; year: number }>(`select number, year from field_jobs where shop_id = $1`, [actor.shopId])).map(
      (r) => `${r.year}|${r.number.toLowerCase()}`,
    ),
  );
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["number", "name", "client"]);
    const errors: string[] = [];
    const packed = [values.number, values.name, values.client].map((v) => qboSubCustomer(v)).find((v) => v != null);
    if (packed) {
      values.client = packed.parent;
      values.number = packed.job;
      values.name = values.name && !qboSubCustomer(values.name) ? values.name : packed.job;
    }
    if (!values.number && values.client) {
      return {
        rowNo, values,
        parsed: { ...values, year: 0, number: "", name: values.name.slice(0, 200) },
        ...finish([], "Customer, not a job.", ""),
      };
    }
    if (!values.number) errors.push("Job number is required.");
    if (!values.name) errors.push("Name is required.");
    const year = values.number ? jobYear(values.number) : 0;
    const key = `${year}|${values.number.toLowerCase()}`;
    let skip = "";
    if (values.number && (have.has(key) || seen.has(key))) skip = "That job number is already on this shop.";
    if (values.number) seen.add(key);
    return { rowNo, values, parsed: { ...values, year, number: values.number.slice(0, 40), name: values.name.slice(0, 200) }, ...finish(errors, errors.length ? "" : skip, "") };
  });
}

async function checkCodes(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
  options: ImportOptions,
): Promise<CheckedRow[]> {
  const template = (options.templateName ?? "").trim();
  let jobId = Number(options.fieldJobId ?? 0);
  if (!jobId && (options.jobNumber ?? "").trim()) {
    const found = await q<{ id: number }>(
      `select id from field_jobs where shop_id = $1 and lower(number) = lower($2) order by id limit 1`,
      [actor.shopId, options.jobNumber],
    );
    jobId = Number(found[0]?.id ?? 0);
    if (!jobId) {
      return raws.map(({ rowNo, cells }) => ({
        rowNo, values: valuesOf(cells, ["code", "description"]), parsed: {}, errors: [`Job ${options.jobNumber} is not on this shop.`], action: "error" as const, note: "",
      }));
    }
  }
  let have = new Set<string>();
  if (jobId) {
    const job = await q(`select 1 from field_jobs where id = $1 and shop_id = $2`, [jobId, actor.shopId]);
    if (!job[0]) {
      return raws.map(({ rowNo, cells }) => ({
        rowNo, values: valuesOf(cells, ["code", "description"]), parsed: {}, errors: ["That job is not on this shop."], action: "error" as const, note: "",
      }));
    }
    have = new Set((await q<{ code: string }>(`select code from job_cost_codes where field_job_id = $1`, [jobId])).map((r) => r.code.toLowerCase()));
  } else if (template) {
    have = new Set(
      (await q<{ code: string }>(`select code from cost_code_templates where shop_id = $1 and lower(name) = lower($2)`, [actor.shopId, template])).map(
        (r) => r.code.toLowerCase(),
      ),
    );
  }
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["code", "description"]);
    const errors: string[] = [];
    const code = values.code.slice(0, 10);
    if (!code) errors.push("Code is required.");
    else if (!COST_CODE_RE.test(code)) errors.push("A cost code is 1–10 letters, numbers and dashes.");
    let skip = "";
    if (code && (have.has(code.toLowerCase()) || seen.has(code.toLowerCase()))) skip = "That code is already in the list.";
    if (code) seen.add(code.toLowerCase());
    return { rowNo, values, parsed: { code, description: values.description.slice(0, 200), template, jobId }, ...finish(errors, errors.length ? "" : skip, "") };
  });
}

async function checkEmployees(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const people = await q<{ name: string; email: string }>(`select name, email from employees where shop_id = $1`, [actor.shopId]);
  const names = new Set(people.map((p) => p.name.toLowerCase()));
  const emails = new Set(people.map((p) => p.email.toLowerCase()).filter(Boolean));
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["name", "email", "role", "rate"]);
    const errors: string[] = [];
    if (!values.name) errors.push("Name is required.");
    const slug = values.role ? roleSlug(values.role) : "estimator";
    if (slug === "owner" || slug === "developer") errors.push("Owner and developer are not imported.");
    else if (!ROLES.has(slug)) errors.push(`Role ${values.role} is not a shop role.`);
    const rate = values.rate ? dollars(values.rate) : null;
    if (values.rate && (rate === null || Number.isNaN(rate) || rate < 0)) errors.push("Labor rate is not a number.");
    const key = (values.email || values.name).toLowerCase();
    let skip = "";
    if (values.email && emails.has(values.email.toLowerCase())) skip = "That email is already on the roster.";
    else if (!values.email && values.name && names.has(values.name.toLowerCase())) skip = "That name is already on the roster.";
    else if (key && seen.has(key)) skip = "Listed twice.";
    if (key) seen.add(key);
    return { rowNo, values, parsed: { ...values, role: slug, rate, name: values.name.slice(0, 200) }, ...finish(errors, errors.length ? "" : skip, "") };
  });
}

async function checkItems(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const pns = raws.map(({ cells }) => valName(cells, valuesOf)).filter(Boolean);
  const have = await shopPartIds(q, actor, pns);
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["name", "description", "price", "cost"]);
    const errors: string[] = [];
    if (!values.name) errors.push("Name is required.");
    const cost = values.cost ? dollars(values.cost) : 0;
    const price = values.price ? dollars(values.price) : 0;
    if (cost !== null && Number.isNaN(cost)) errors.push("Cost is not a number.");
    if (price !== null && Number.isNaN(price)) errors.push("Price is not a number.");
    let skip = "";
    const key = values.name.toLowerCase();
    if (key && (have.has(key) || seen.has(key))) skip = "That part number is already in the catalog.";
    if (key) seen.add(key);
    return {
      rowNo, values,
      parsed: { ...values, cost: cost ?? 0, price: price ?? 0, name: values.name.slice(0, 80) },
      ...finish(errors, errors.length ? "" : skip, ""),
    };
  });
}

function valName(cells: string[], valuesOf: (cells: string[], keys: string[]) => Record<string, string>): string {
  return valuesOf(cells, ["name"]).name;
}

async function checkLines(
  q: Query,
  actor: ImportActor,
  kind: SharedKind,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
  options: ImportOptions,
): Promise<CheckedRow[]> {
  const number = (options.projectNumber ?? "").trim();
  const projects = number
    ? await q<{ id: number; user_id: string; status: string; bid_state: string | null }>(
        `select id, user_id, status, bid_state from projects
         where number = $1
           and (user_id = $2 or user_id = $3 or user_id in (select user_id from employees where shop_id = $2 and user_id is not null))
         order by id limit 1`,
        [number, actor.shopId, actor.userId],
      )
    : [];
  const project = projects[0];
  const pns = raws.map(({ cells }) => valuesOf(cells, ["part"]).part).filter(Boolean);
  const parts = await shopPartIds(q, actor, pns);
  const descriptions = [...new Set(raws.map(({ cells }) => valuesOf(cells, ["description"]).description.trim().toLowerCase()).filter(Boolean))];
  const pricedByDesc = new Map<string, { partNumber: string; unitCost: number }>();
  if (descriptions.length) {
    const priced = await q<{ description: string; part_number: string; unit_cost: number }>(
      `select description, part_number, unit_cost from parts
        where lower(btrim(description)) = any($1::text[])
          and coalesce(unit_cost, 0) > 0
          and (user_id = $2 or user_id = $3 or user_id in (select user_id from employees where shop_id = $2 and user_id is not null))`,
      [descriptions, actor.shopId, actor.userId],
    );
    for (const row of priced) {
      const key = row.description.trim().toLowerCase();
      if (!pricedByDesc.has(key)) pricedByDesc.set(key, { partNumber: row.part_number, unitCost: Number(row.unit_cost) || 0 });
    }
  }
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["part", "description", "qty", "unit", "cost", "section"]);
    const errors: string[] = [];
    if (!number) errors.push("Enter the estimate number these lines belong to.");
    else if (!project) errors.push(`Estimate ${number} is not on this shop.`);
    else if (project.status === "estimate" && project.bid_state === "published") errors.push(PUBLISHED_REVISION_LOCK);
    else if (project.status === "estimate" && project.bid_state === "accepted") errors.push(ACCEPTED_ESTIMATE_LOCK);
    if (!values.description && !values.part) errors.push("Description or part number is required.");
    const qty = num(values.qty);
    if (qty === null || qty <= 0) errors.push("Quantity must be greater than 0.");
    const cost = values.cost ? dollars(values.cost) : 0;
    if (cost !== null && Number.isNaN(cost)) errors.push("Unit cost is not a number.");
    const catalogHit = pricedByDesc.get(values.description.trim().toLowerCase());
    const shadow = zeroCostProblem({
      section: values.section || (kind === "takeoff_lines" ? "Takeoff" : "Material"),
      description: values.description || values.part,
      partNumber: values.part,
      unitCost: cost ?? 0,
      qty: qty ?? 1,
      catalog: catalogHit
        ? [{ description: values.description, partNumber: catalogHit.partNumber, unitCost: catalogHit.unitCost, isAssembly: false }]
        : [],
      pricedSiblings: [],
    });
    if (shadow.error && !values.part.trim() && !(Number(cost) > 0)) errors.push(shadow.error);
    let flag = "";
    if (values.part && !parts.has(values.part.toLowerCase())) flag = `No catalog part ${values.part}.`;
    const section = values.section || (kind === "takeoff_lines" ? "Takeoff" : "Material");
    return {
      rowNo, values,
      parsed: {
        part: values.part.slice(0, 80),
        description: (values.description || values.part).slice(0, 500),
        qty: qty ?? 0,
        unit: (values.unit || "ea").slice(0, 20),
        cost: cost ?? 0,
        section: section.slice(0, 80),
        projectId: project?.id ?? 0,
        projectUser: project?.user_id ?? "",
        partId: parts.get(values.part.toLowerCase()) ?? 0,
      },
      ...finish(errors, "", errors.length ? "" : flag),
    };
  });
}

/** "7:00 AM" and "16:00" become minutes from midnight. Blank stays blank. */
function clockMin(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59 || h > 24) return null;
  const ap = m[3];
  if (ap === "am") {
    if (h === 12) h = 0;
    if (h > 12) return null;
  } else if (ap === "pm") {
    if (h > 12) return null;
    if (h < 12) h += 12;
  } else if (h === 24) {
    if (min !== 0) return null;
    return 24 * 60;
  }
  if (h > 23) return null;
  return h * 60 + min;
}

function clockKey(raw: string): string {
  const n = clockMin(raw);
  return n == null ? raw.trim().toLowerCase() : String(n);
}

function timeBucket(userId: string, date: string, jobId: unknown, note: string, start: string, end: string): string {
  const job = jobId == null || jobId === "" ? "" : String(jobId);
  return `${userId}|${date}|${job}|${note.trim().toLowerCase()}|${start}|${end}`;
}

/** Same employee, day, job, note, clock times and hours is a re-import. A later punch the same day is not. */
async function markDuplicateTime(q: Query, rows: CheckedRow[]): Promise<void> {
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.action === "error" || !row.parsed.userId || !row.parsed.date) continue;
    const key = `${timeBucket(String(row.parsed.userId), String(row.parsed.date), row.parsed.jobId, String(row.parsed.note ?? ""), String(row.parsed.startKey ?? ""), String(row.parsed.endKey ?? ""))}|${roundHours(Number(row.parsed.hours))}`;
    if (seen.has(key)) {
      row.action = "skip";
      row.note = "That time is listed twice.";
      continue;
    }
    seen.add(key);
  }
  const open = rows.filter((row) => row.action !== "error" && row.action !== "skip" && row.parsed.userId && row.parsed.date);
  if (!open.length) return;
  const segs = await q<{ user_id: string; work_date: string; hours: number; field_job_id: number | null; note: string; in_min: number | null; out_min: number | null }>(
    `select user_id, work_date::text as work_date, hours, field_job_id, note, in_min, out_min
     from time_segments
     where user_id = any($1::text[]) and work_date = any($2::date[])`,
    [[...new Set(open.map((row) => String(row.parsed.userId)))], [...new Set(open.map((row) => String(row.parsed.date)))]],
  );
  const pools = new Map<string, number[]>();
  for (const seg of segs) {
    const bucket = timeBucket(
      seg.user_id,
      String(seg.work_date).slice(0, 10),
      seg.field_job_id,
      seg.note ?? "",
      seg.in_min == null ? "" : String(Number(seg.in_min)),
      seg.out_min == null ? "" : String(Number(seg.out_min)),
    );
    pools.set(bucket, [...(pools.get(bucket) ?? []), Number(seg.hours)]);
  }
  const byBucket = new Map<string, CheckedRow[]>();
  for (const row of open) {
    const bucket = timeBucket(
      String(row.parsed.userId),
      String(row.parsed.date),
      row.parsed.jobId,
      String(row.parsed.note ?? ""),
      String(row.parsed.startKey ?? ""),
      String(row.parsed.endKey ?? ""),
    );
    byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), row]);
  }
  for (const [bucket, group] of byBucket) {
    const pool = [...(pools.get(bucket) ?? [])];
    for (const row of group) {
      const hours = roundHours(Number(row.parsed.hours));
      const exact = pool.findIndex((got) => Math.abs(roundHours(got) - hours) < 0.01);
      if (exact >= 0) {
        pool.splice(exact, 1);
        row.action = "skip";
        row.note = "Already imported.";
      }
    }
    const left = group.filter((row) => row.action !== "skip");
    if (left.length === 1 && pool.length) {
      const sum = roundHours(pool.reduce((n, got) => n + got, 0));
      if (Math.abs(sum - roundHours(Number(left[0].parsed.hours))) < 0.01) {
        left[0].action = "skip";
        left[0].note = "Already imported.";
      }
    }
  }
}

async function checkTime(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const people = await q<{ name: string; user_id: string | null }>(
    `select name, user_id from employees where shop_id = $1 and active`,
    [actor.shopId],
  );
  const byName = new Map<string, { name: string; user_id: string | null }[]>();
  for (const p of people) {
    const k = p.name.toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), p]);
  }
  const rules = await readShopTime(q, actor.shopId);
  const jobs = await q<{ id: number; number: string }>(`select id, number from field_jobs where shop_id = $1`, [actor.shopId]);
  const jobByNumber = new Map(jobs.map((j) => [j.number.toLowerCase(), Number(j.id)]));
  const draft: CheckedRow[] = [];
  for (const { rowNo, cells } of raws) {
    const values = valuesOf(cells, ["name", "date", "hours", "job", "note", "pay", "start", "end"]);
    const errors: string[] = [];
    const hits = byName.get(values.name.toLowerCase()) ?? [];
    if (!values.name) errors.push("Employee is required.");
    else if (!hits.length) errors.push(`No employee named ${values.name}.`);
    else if (hits.length > 1) errors.push(`${values.name} matches more than one employee.`);
    else if (!hits[0].user_id) errors.push(`${values.name} has no login, so time cannot be posted.`);
    const date = values.date ? parseDate(values.date) : "";
    if (!values.date) errors.push("Date is required.");
    else if (!date) errors.push("Date is not a date.");
    const hours = num(values.hours);
    if (hours === null || hours <= 0) errors.push("Hours must be greater than 0.");
    let jobId: number | null = null;
    if (values.job) {
      jobId = jobByNumber.get(values.job.toLowerCase()) ?? null;
      if (!jobId) errors.push(`Job ${values.job} is not on this shop.`);
    }
    const pay = /ot|overtime/i.test(values.pay) ? "ot" : "straight";
    const startMin = clockMin(values.start);
    const endMin = clockMin(values.end);
    draft.push({
      rowNo, values,
      parsed: {
        userId: hits[0]?.user_id ?? "",
        date: date || "",
        hours: hours ?? 0,
        jobId,
        note: values.note.slice(0, 300),
        pay,
        splits: [],
        startKey: clockKey(values.start),
        endKey: clockKey(values.end),
        inMin: startMin,
        outMin: endMin,
      },
      errors, action: errors.length ? "error" : "create", note: "",
    });
  }
  await markDuplicateTime(q, draft);
  const groups = new Map<string, CheckedRow[]>();
  for (const row of draft) {
    if (row.action === "error" || row.action === "skip" || !row.parsed.userId || !row.parsed.date) continue;
    const key = `${row.parsed.userId}|${weekStartOf(String(row.parsed.date), rules.weekStart)}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const [key, rows] of groups) {
    const [userId, start] = key.split("|");
    const week = await q<{ status: string }>(`select status from time_weeks where user_id = $1 and week_start = $2::date`, [userId, start]);
    if (week[0] && week[0].status !== "rejected") {
      for (const row of rows) {
        row.errors.push(`Week of ${start} is closed.`);
        row.action = "error";
      }
      continue;
    }
    const prior = await q<{ work_date: string; hours: number; pay: string }>(
      `select work_date::text, hours, pay from time_segments
       where user_id = $1 and work_date >= $2::date and work_date < $3::date
       order by work_date, id`,
      [userId, start, addDays(start, 7)],
    );
    const ordered = [...rows].sort((a, b) => String(a.parsed.date).localeCompare(String(b.parsed.date)) || a.rowNo - b.rowNo);
    const splits = assignStraightUntil40(
      prior.map((p) => ({ workDate: String(p.work_date).slice(0, 10), hours: Number(p.hours), pay: p.pay })),
      ordered.map((r) => ({ workDate: String(r.parsed.date), hours: Number(r.parsed.hours), pay: String(r.parsed.pay) })),
      Number(rules.weekHours),
      { weekendOt: rules.weekendOt },
    );
    ordered.forEach((row, i) => {
      row.parsed.splits = splits[i];
    });
  }
  return draft;
}

async function timeCodeId(q: Query): Promise<number> {
  const rows = await q<{ id: number }>(`select id from time_codes order by id limit 1`);
  if (rows[0]) return Number(rows[0].id);
  const ins = await q<{ id: number }>(`insert into time_codes (code, name, sort_order) values (1, 'Regular', 10) on conflict (code) do nothing returning id`);
  if (ins[0]) return Number(ins[0].id);
  return Number((await q<{ id: number }>(`select id from time_codes where code = 1`))[0].id);
}

async function shopProject(q: Query, actor: ImportActor, number: string): Promise<{ id: number; user_id: string } | null> {
  const direct = await q<{ id: number; user_id: string }>(
    `select id, user_id from projects
     where number = $1
       and (user_id = $2 or user_id = $3 or user_id in (select user_id from employees where shop_id = $2 and user_id is not null))
     order by id limit 1`,
    [number, actor.shopId, actor.userId],
  );
  if (direct[0]) return direct[0];
  const viaJob = await q<{ id: number; user_id: string }>(
    `select p.id, p.user_id from field_jobs j
     join projects p on p.number = j.source_ref and p.user_id = j.user_id
     where j.shop_id = $1 and lower(j.number) = lower($2)
     order by p.id limit 1`,
    [actor.shopId, number],
  );
  return viaJob[0] ?? null;
}

async function checkCandidates(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
  options: ImportOptions,
): Promise<CheckedRow[]> {
  const title = (options.recruitJob ?? "").trim();
  const jobs = title
    ? await q<{ id: number }>(`select id from recruit_job where shop_id = $1 and lower(title) = lower($2)`, [actor.shopId, title])
    : [];
  const existing = await q<{ email: string }>(`select email from recruit_candidate where shop_id = $1 and email <> ''`, [actor.shopId]);
  const have = new Set(existing.map((r) => r.email.toLowerCase()));
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["name", "email", "phone", "resume"]);
    const errors: string[] = [];
    if (!values.name) errors.push("Name is required.");
    if (title && jobs.length === 0) errors.push(`Job ${title} is not on this shop.`);
    if (title && jobs.length > 1) errors.push(`${title} matches more than one job.`);
    const email = values.email.toLowerCase();
    let skip = "";
    if (email && (have.has(email) || seen.has(email))) skip = "That email is already a candidate.";
    if (email) seen.add(email);
    return {
      rowNo, values,
      parsed: { name: values.name.slice(0, 200), email: values.email.slice(0, 200), phone: values.phone.slice(0, 40), jobId: jobs.length === 1 ? Number(jobs[0].id) : 0 },
      ...finish(errors, errors.length ? "" : skip, ""),
    };
  });
}

async function checkExpenses(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
  options: ImportOptions,
): Promise<CheckedRow[]> {
  const number = (options.projectNumber ?? "").trim();
  const project = number ? await shopProject(q, actor, number) : null;
  const have = new Set<string>();
  if (project) {
    const rows = await q<{ vendor: string; amount: number; spent_on: string | null }>(
      `select vendor, amount, spent_on::text as spent_on from expense_items where project_id = $1`,
      [project.id],
    );
    for (const row of rows) have.add(expenseKey(row.vendor, Number(row.amount), row.spent_on ? String(row.spent_on).slice(0, 10) : ""));
  }
  const seen = new Set<string>();
  return raws.map(({ rowNo, cells }) => {
    const values = valuesOf(cells, ["vendor", "amount", "date", "code", "notes", "receipt"]);
    const errors: string[] = [];
    if (!number) errors.push("Enter the job or estimate number these expenses belong to.");
    else if (!project) errors.push(`Job ${number} is not on this shop.`);
    if (!values.vendor) errors.push("Vendor is required.");
    const amount = values.amount ? dollars(values.amount) : null;
    if (amount === null || Number.isNaN(amount) || amount <= 0) errors.push("Amount must be greater than 0.");
    const date = values.date ? parseDate(values.date) : null;
    if (values.date && !date) errors.push("Date is not a date.");
    const key = expenseKey(values.vendor, amount ?? 0, date || "");
    let skip = "";
    if (!errors.length && (have.has(key) || seen.has(key))) skip = "Already imported.";
    if (!errors.length) seen.add(key);
    return {
      rowNo, values,
      parsed: {
        vendor: values.vendor.slice(0, 200),
        amount: amount ?? 0,
        date: date || null,
        code: values.code.slice(0, 80),
        notes: values.notes.slice(0, 500),
        projectId: project?.id ?? 0,
        projectUser: project?.user_id ?? actor.userId,
      },
      ...finish(errors, errors.length ? "" : skip, ""),
    };
  });
}

function expenseKey(vendor: string, amount: number, date: string): string {
  return `${vendor.trim().toLowerCase()}|${(Math.round(amount * 100) / 100).toFixed(2)}|${date}`;
}

async function checkBom(
  q: Query,
  actor: ImportActor,
  raws: { rowNo: number; cells: string[] }[],
  valuesOf: (cells: string[], keys: string[]) => Record<string, string>,
): Promise<CheckedRow[]> {
  const pns = raws.flatMap(({ cells }) => {
    const v = valuesOf(cells, ["component", "assemblyPn"]);
    return [v.component, v.assemblyPn].filter(Boolean);
  });
  const found = new Map<string, { id: number; assembly: boolean }>();
  if (pns.length) {
    const rows = await q<{ id: number; part_number: string; is_assembly: boolean }>(
      `select id, part_number, coalesce(is_assembly, false) as is_assembly from parts
       where lower(part_number) = any($1::text[])
         and (user_id = $2 or user_id = $3 or user_id in (select user_id from employees where shop_id = $2 and user_id is not null))`,
      [pns.map((p) => p.toLowerCase()), actor.shopId, actor.userId],
    );
    for (const r of rows) found.set(r.part_number.toLowerCase(), { id: Number(r.id), assembly: Boolean(r.is_assembly) });
  }
  const seen = new Set<string>();
  const out: CheckedRow[] = [];
  for (const { rowNo, cells } of raws) {
    const values = valuesOf(cells, ["assembly", "assemblyPn", "component", "qty", "notes"]);
    const errors: string[] = [];
    if (!values.assembly && !values.assemblyPn) errors.push("Assembly name or part number is required.");
    if (!values.component) errors.push("Component part number is required.");
    const qty = num(values.qty);
    if (qty === null || qty <= 0) errors.push("Quantity must be greater than 0.");
    const finishedGood =
      !!values.component &&
      ((!!values.assemblyPn && values.component.toLowerCase() === values.assemblyPn.toLowerCase()) ||
        (!!values.assembly && values.component.toLowerCase() === values.assembly.toLowerCase()));
    if (finishedGood) {
      out.push({
        rowNo, values,
        parsed: { assembly: values.assembly.slice(0, 200), assemblyPn: values.assemblyPn.slice(0, 80), componentId: 0, assemblyId: 0, qty: 0, notes: "" },
        ...finish([], "Finished good, not a component.", ""),
      });
      continue;
    }
    const component = found.get(values.component.toLowerCase());
    if (values.component && !component) errors.push(`No catalog part ${values.component}.`);
    if (component?.assembly) errors.push(`${values.component} is an assembly. A kit only takes parts.`);
    const parent = values.assemblyPn ? found.get(values.assemblyPn.toLowerCase()) : undefined;
    if (parent && !parent.assembly) errors.push(`${values.assemblyPn} is a part, not an assembly.`);
    if (values.assemblyPn && values.component && values.assemblyPn.toLowerCase() === values.component.toLowerCase()) {
      errors.push("An assembly cannot contain itself.");
    }
    const key = `${(values.assemblyPn || values.assembly).toLowerCase()}|${values.component.toLowerCase()}`;
    let skip = "";
    if (!errors.length && seen.has(key)) skip = "That component is already listed on this assembly.";
    if (parent && component) {
      const already = await q(
        `select 1 from assembly_members where assembly_id = $1 and component_id = $2 limit 1`,
        [parent.id, component.id],
      );
      if (already.length) skip = "Already on this assembly.";
    }
    if (!errors.length) seen.add(key);
    out.push({
      rowNo, values,
      parsed: {
        assembly: values.assembly.slice(0, 200),
        assemblyPn: values.assemblyPn.slice(0, 80),
        componentId: component && !component.assembly ? component.id : 0,
        assemblyId: parent?.assembly ? parent.id : 0,
        qty: qty ?? 0,
        notes: values.notes.slice(0, 300),
      },
      ...finish(errors, errors.length ? "" : skip, ""),
    });
  }
  return out;
}

async function writeCandidate(q: Query, actor: ImportActor, row: CheckedRow, format: SharedFormat | null, ctx?: WriteCtx): Promise<Written> {
  const p = row.parsed;
  const id = (await q<{ id: string }>(
    `insert into recruit_candidate (shop_id, name, email, phone, source, source_format, created_by)
     values ($1, $2, $3, $4, 'import', $5, $6) returning id::text`,
    [actor.shopId, p.name, p.email ?? "", p.phone ?? "", format, actor.userId],
  ))[0].id;
  const extras: { table: string; ids: string[] }[] = [];
  const jobId = Number(p.jobId ?? 0);
  if (jobId && ctx?.batchId && resumeStorageReady()) {
    const files = await q<{ filename: string; mime: string; bytes: Uint8Array | null; scan_status: string }>(
      `select filename, mime, bytes, scan_status from shop_import_files
       where batch_id = $1 and shop_id = $2 and matched_row = $3 and scan_status in ('clean', 'pending') and bytes is not null`,
      [ctx.batchId, actor.shopId, row.rowNo],
    );
    if (files.length) {
      let stage = (await q<{ id: number }>(
        `select id from recruit_stage where shop_id = $1 and kind = 'active' order by sort_order, id limit 1`,
        [actor.shopId],
      ))[0];
      if (!stage) {
        await q(
          `insert into recruit_stage (shop_id, name, sort_order, kind) values ($1, 'Applied', 10, 'active') on conflict (shop_id, name) do nothing`,
          [actor.shopId],
        );
        stage = (await q<{ id: number }>(`select id from recruit_stage where shop_id = $1 and name = 'Applied'`, [actor.shopId]))[0];
      }
      const app = (await q<{ id: string }>(
        `insert into recruit_application (shop_id, job_id, candidate_id, stage_id) values ($1, $2, $3, $4) returning id::text`,
        [actor.shopId, jobId, id, stage?.id ?? null],
      ))[0].id;
      for (const file of files) {
        const bytes = asBytes(file.bytes);
        if (!bytes?.length) continue;
        const sealed = await seal(bytes);
        const put = await putModuleFile({ query: q } as unknown as Sql, {
          moduleId: "recruit",
          shopId: actor.shopId,
          bytes: Buffer.from(sealed, "utf8"),
        });
        const saved = (await q<{ id: string }>(
          `insert into recruit_file (shop_id, application_id, filename, mime, size, sha256, scan_status, storage, data_enc, volume_key, uploaded_by)
           values ($1, $2, $3, $4, $5, $6, $7, 'volume', null, $8, $9) returning id::text`,
          [
            actor.shopId,
            app,
            file.filename,
            file.mime || "application/pdf",
            bytes.length,
            createHash("sha256").update(bytes).digest("hex"),
            file.scan_status === "clean" ? "clean" : "pending",
            put.id,
            actor.userId,
          ],
        ))[0].id;
        extras.push({ table: "recruit_file", ids: [saved] });
      }
    }
  }
  return { table: "recruit_candidate", ids: [id], extras };
}

async function writeExpense(q: Query, actor: ImportActor, row: CheckedRow, format: SharedFormat | null, ctx?: WriteCtx): Promise<Written> {
  const p = row.parsed;
  let documentId: number | null = null;
  if (ctx?.batchId) {
    const files = await q<{ filename: string; bytes: Uint8Array | null }>(
      `select filename, bytes from shop_import_files
       where batch_id = $1 and shop_id = $2 and matched_row = $3
         and scan_status in ('clean', 'pending') and bytes is not null
       order by id limit 1`,
      [ctx.batchId, actor.shopId, row.rowNo],
    );
    const bytes = asBytes(files[0]?.bytes);
    if (bytes?.length && files[0]) {
      // Posted, not queued, so the receipt is on the expense and stays off the ingest queue.
      const put = await putModuleFile({ query: q } as unknown as Sql, { moduleId: "expense", shopId: actor.shopId, bytes });
      documentId = Number((await q<{ id: number }>(
        `insert into documents (user_id, shop_id, scope, kind, project_id, filename, status, file_data, volume_id, volume_key, file_sha256)
         values ($1, $2, 'job', 'expense', $3, $4, 'posted', null, $5, $6, $7) returning id`,
        [p.projectUser || actor.userId, actor.shopId, p.projectId || null, files[0].filename, put.volumeId, put.id, put.sha256],
      ))[0].id);
    }
  }
  const id = (await q<{ id: string }>(
    `insert into expense_items (user_id, project_id, document_id, vendor, amount, spent_on, cost_code, notes, approval_status, source_format)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9) returning id::text`,
    [p.projectUser || actor.userId, p.projectId, documentId, p.vendor, p.amount, p.date, p.code ?? "", p.notes ?? "", format],
  ))[0].id;
  return { table: "expense_items", ids: [id] };
}

async function nextAsmNumber(q: Query, shopId: string): Promise<string> {
  const rows = await q<{ part_number: string }>(
    `select part_number from parts where user_id = $1 and part_number like 'ASM-%'`,
    [shopId],
  );
  let max = 0;
  for (const row of rows) {
    const m = /^ASM-(\d+)$/i.exec(row.part_number);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `ASM-${String(max + 1).padStart(6, "0")}`;
}

function asBytes(value: unknown): Buffer | null {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string") {
    if (value.startsWith("\\x")) return Buffer.from(value.slice(2), "hex");
    return Buffer.from(value, "base64");
  }
  return null;
}

async function writeBom(q: Query, actor: ImportActor, row: CheckedRow, format: SharedFormat | null, ctx?: WriteCtx): Promise<Written> {
  const p = row.parsed;
  const key = String(p.assemblyPn || p.assembly).toLowerCase();
  let assemblyId = Number(p.assemblyId ?? 0) || ctx?.assemblies?.get(key) || 0;
  let created = false;
  if (!assemblyId && p.assemblyPn) {
    const existing = await q<{ id: number }>(
      `select id from parts where lower(part_number) = lower($1) and coalesce(is_assembly, false) = true
         and (user_id = $2 or user_id = $3) order by id limit 1`,
      [p.assemblyPn, actor.shopId, actor.userId],
    );
    assemblyId = Number(existing[0]?.id ?? 0);
  }
  if (!assemblyId && p.assembly) {
    const existing = await q<{ id: number }>(
      `select id from parts where lower(description) = lower($1) and coalesce(is_assembly, false) = true
         and source_format is not null and (user_id = $2 or user_id = $3)
       order by id desc limit 1`,
      [p.assembly, actor.shopId, actor.userId],
    );
    assemblyId = Number(existing[0]?.id ?? 0);
  }
  if (!assemblyId) {
    const number = p.assemblyPn ? String(p.assemblyPn) : await nextAsmNumber(q, actor.shopId);
    const officeId = await partOfficeForInsert(q, actor.shopId, actor.userId);
    assemblyId = Number((await q<{ id: number }>(
      officeId == null
        ? `insert into parts (user_id, part_number, description, section, unit, unit_cost, notes, is_assembly, source_format)
           values ($1, $2, $3, 'Assembly', 'ea', 0, $4, true, $5) returning id`
        : `insert into parts (user_id, part_number, description, section, unit, unit_cost, notes, is_assembly, source_format, office_id)
           values ($1, $2, $3, 'Assembly', 'ea', 0, $4, true, $5, $6) returning id`,
      officeId == null
        ? [actor.shopId, number, p.assembly || number, p.notes ?? "", format]
        : [actor.shopId, number, p.assembly || number, p.notes ?? "", format, officeId],
    ))[0].id);
    created = true;
  }
  const memberId = (await q<{ id: string }>(
    `insert into assembly_members (user_id, assembly_id, component_id, qty, source_format)
     values ($1, $2, $3, $4, $5) returning id::text`,
    [actor.shopId, assemblyId, p.componentId, p.qty, format],
  ))[0].id;
  await q(ASSEMBLY_ROLLUP_SQL, [assemblyId]);
  ctx?.assemblies?.set(key, assemblyId);
  if (created) return { table: "parts", ids: [String(assemblyId)], extras: [{ table: "assembly_members", ids: [memberId] }] };
  return { table: "assembly_members", ids: [memberId] };
}

export async function writeRow(q: Query, actor: ImportActor, kind: SharedKind, row: CheckedRow, format: SharedFormat | null, ctx?: WriteCtx): Promise<Written> {
  const p = row.parsed;
  if (kind === "crm_companies") {
    const companies = ctx?.companies ?? new Map<string, string>();
    if (ctx && !ctx.companies) ctx.companies = companies;
    const key = String(p.name ?? "").trim().toLowerCase();
    let companyId = companies.get(key) ?? "";
    if (!p.skipCompany && !companyId) {
      companyId = (await q<{ id: string }>(
        `insert into crm_accounts (shop_id, name, kind, phone, website, address, notes, source_format, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id::text`,
        [actor.shopId, p.name, p.linkCustomerId ? "customer" : "prospect", p.phone ?? "", p.website ?? "", p.address ?? "", p.notes ?? "", format, actor.userId],
      ))[0].id;
      if (key) companies.set(key, companyId);
      if (p.linkCustomerId) {
        await q(`update acct_customers set crm_account_id = $1::uuid where id = $2 and shop_id = $3 and crm_account_id is null`, [companyId, p.linkCustomerId, actor.shopId]);
      }
    }
    const jobName = String(p.jobName ?? "").trim();
    if (!jobName) return { table: "crm_accounts", ids: [companyId] };
    const year = jobYear(jobName);
    const number = jobName.slice(0, 40);
    const existing = await q<{ id: string }>(
      `select id::text from field_jobs where shop_id = $1 and year = $2 and lower(number) = lower($3) limit 1`,
      [actor.shopId, year, number],
    );
    if (existing[0]) throw new ImportError(`${number} is already a job on this shop.`);
    let jobId = "";
    try {
      jobId = (await q<{ id: string }>(
        `insert into field_jobs (user_id, number, name, client, industry, year, shop_id, source_format)
         values ($1, $2, $3, $4, 'General', $5, $6, $7) returning id::text`,
        [actor.userId, number, jobName.slice(0, 200), String(p.name ?? "").slice(0, 200), year, actor.shopId, format],
      ))[0].id;
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String((err as { code?: string }).code) : "";
      if (code === "23505") throw new ImportError(`${number} is already a job on this shop.`);
      throw err;
    }
    if (!companyId) return { table: "field_jobs", ids: [jobId] };
    return { table: "crm_accounts", ids: [companyId], extras: [{ table: "field_jobs", ids: [jobId] }] };
  }
  if (kind === "crm_contacts") {
    const id = (await q<{ id: string }>(
      `insert into crm_contacts (shop_id, account_id, name, title, email, phone, source_format, created_by)
       values ($1, $2::uuid, $3, $4, $5, $6, $7, $8) returning id::text`,
      [actor.shopId, p.accountId, p.name, p.title ?? "", p.email ?? "", p.phone ?? "", format, actor.userId],
    ))[0].id;
    return { table: "crm_contacts", ids: [id] };
  }
  if (kind === "crm_opportunities") {
    const id = (await q<{ id: string }>(
      `insert into crm_opportunities (shop_id, account_id, name, stage, amount, close_date, source_format, owner_user_id)
       values ($1, $2::uuid, $3, $4, $5, $6, $7, $8) returning id::text`,
      [actor.shopId, p.accountId, p.name, p.stage, p.amount ?? 0, p.close, format, actor.userId],
    ))[0].id;
    return { table: "crm_opportunities", ids: [id] };
  }
  if (kind === "jobs") {
    const id = (await q<{ id: string }>(
      `insert into field_jobs (user_id, number, name, client, industry, year, shop_id, source_format)
       values ($1, $2, $3, $4, 'General', $5, $6, $7) returning id::text`,
      [actor.userId, p.number, p.name, p.client ?? "", p.year, actor.shopId, format],
    ))[0].id;
    return { table: "field_jobs", ids: [id] };
  }
  if (kind === "cost_codes") {
    if (p.template) {
      const id = (await q<{ id: string }>(
        `insert into cost_code_templates (shop_id, name, code, description, source_format, created_by)
         values ($1, $2, $3, $4, $5, $6) returning id::text`,
        [actor.shopId, p.template, p.code, p.description ?? "", format, actor.userId],
      ))[0].id;
      return { table: "cost_code_templates", ids: [id] };
    }
    const id = (await q<{ id: string }>(
      `insert into job_cost_codes (field_job_id, code, description, sort_order, created_by, source_format)
       values ($1, $2, $3, $4, $5, $6) returning id::text`,
      [p.jobId, p.code, p.description ?? "", row.rowNo, actor.userId, format],
    ))[0].id;
    return { table: "job_cost_codes", ids: [id] };
  }
  if (kind === "employees") {
    const id = (await q<{ id: string }>(
      `insert into employees (shop_id, name, email, role, active, labor_rate, source_format)
       values ($1, $2, $3, $4, true, $5, $6) returning id::text`,
      [actor.shopId, p.name, p.email ?? "", p.role, p.rate, format],
    ))[0].id;
    return { table: "employees", ids: [id] };
  }
  if (kind === "items") {
    const officeId = await partOfficeForInsert(q, actor.shopId, actor.userId);
    const id = (await q<{ id: string }>(
      officeId == null
        ? `insert into parts (user_id, part_number, description, unit_cost, list_price, source_format)
           values ($1, $2, $3, $4, $5, $6) returning id::text`
        : `insert into parts (user_id, part_number, description, unit_cost, list_price, source_format, office_id)
           values ($1, $2, $3, $4, $5, $6, $7) returning id::text`,
      officeId == null
        ? [actor.shopId, p.name, p.description || p.name, p.cost ?? 0, p.price ?? 0, format]
        : [actor.shopId, p.name, p.description || p.name, p.cost ?? 0, p.price ?? 0, format, officeId],
    ))[0].id;
    return { table: "parts", ids: [id] };
  }
  if (kind === "candidates") return writeCandidate(q, actor, row, format, ctx);
  if (kind === "expenses") return writeExpense(q, actor, row, format, ctx);
  if (kind === "bom") return writeBom(q, actor, row, format, ctx);
  if (kind === "estimate_lines" || kind === "takeoff_lines") {
    const parent = await q<{ status: string; bid_state: string | null }>(
      `select status, bid_state from projects where id = $1`,
      [p.projectId],
    );
    assertProposalEditable(parent[0]?.status, parent[0]?.bid_state);
    if (!(Number(p.cost) > 0) && !String(p.part ?? "").trim()) {
      const hit = await q<{ part_number: string; unit_cost: number }>(
        `select part_number, unit_cost from parts
          where user_id = $1 and lower(btrim(description)) = lower(btrim($2)) and coalesce(unit_cost, 0) > 0
          limit 1`,
        [actor.shopId, p.description],
      );
      const shadow = zeroCostProblem({
        section: String(p.section ?? "Material"),
        description: String(p.description ?? ""),
        partNumber: "",
        unitCost: 0,
        qty: Number(p.qty) || 1,
        catalog: hit[0]
          ? [{ description: String(p.description ?? ""), partNumber: hit[0].part_number, unitCost: Number(hit[0].unit_cost) || 0, isAssembly: false }]
          : [],
        pricedSiblings: [],
      });
      if (shadow.error) throw new ImportError(shadow.error);
    }
    const id = (await q<{ id: string }>(
      `insert into line_items (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, source_format)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id::text`,
      [p.projectUser, p.projectId, p.section, p.part ?? "", p.description, p.qty, p.unit, p.cost ?? 0, row.rowNo, format],
    ))[0].id;
    return { table: "line_items", ids: [id] };
  }
  const codeId = await timeCodeId(q);
  const splits = (p.splits as { straight: number; ot: number } | undefined) ?? { straight: Number(p.hours), ot: 0 };
  const ids: string[] = [];
  const insert = async (hours: number, pay: string) => {
    if (hours <= 0) return;
    const id = (await q<{ id: string }>(
      `insert into time_segments (user_id, work_date, in_min, out_min, hours, pay, charge, code_id, note, field_job_id, source_format)
       values ($1, $2::date, $3, $4, $5, $6, $6, $7, $8, $9, $10) returning id::text`,
      [p.userId, p.date, p.inMin ?? null, p.outMin ?? null, hours, pay, codeId, p.note ?? "", p.jobId, format],
    ))[0].id;
    ids.push(id);
  };
  await insert(splits.straight, "straight");
  await insert(splits.ot, "ot");
  return { table: "time_segments", ids };
}
