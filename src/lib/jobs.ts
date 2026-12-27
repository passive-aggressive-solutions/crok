import { lookupJobOffice } from "@/lib/job-office-match";
import { takeNextNumber } from "@/lib/job-guard-core";
import { acceptEstimateOnce } from "@/lib/accept-estimate";
import { allocateEstimateNumber } from "@/lib/estimate-number";
import { estimateYear } from "@/lib/estimate-number-core";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import type { Query } from "@/lib/approvals-settings";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { EstimateLockError, assertProposalEditable, proposalDisplayEditable, wonCopyIsLocked } from "@/lib/accepted-estimate-lock";
import { assertNewEstimate, civilDate, estimateDueForSave } from "@/lib/estimate-due";
import { readProjectList } from "@/lib/estimate-list-core";
import { importLinesForProject, prepareEstimates } from "@/lib/import-estimates";
import { copyShopEstimateDefaults } from "@/lib/estimate-setup-core";
import { readPrintPrefs } from "@/lib/print-prefs";
import { prepareTerms } from "@/lib/terms";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { getSql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import { attachmentDir } from "@/lib/attach-dir";
import { noteChange } from "@/lib/changelog";
import { jobEditMiddleware, jobViewMiddleware } from "@/lib/job-scope";
import { discardUpload, readOwnedUpload } from "@/lib/file-chunks";
import { listShopFilesForProject, readOwnedShelf, removeShopFile, storeShopFile } from "@/lib/shelf";
import { SHELF_FILE_MAX_BYTES, requestMaxBytes } from "@/lib/upload-limit";
import { money } from "@/lib/money";
import { resolveAddedCatalogLine } from "@/lib/estimate-line-price";
import {
  CHANGE_STATUSES,
  JOB_STATUSES,
  READY_LINES,
  parseBusinessTabs,
  type ChangeStatus,
  type JobStatus,
} from "@/lib/sections";
import { assertCanEditMiscFlag, DEFAULT_MISC_PCT, writeMiscFlagAudit } from "@/lib/misc-flag";
import { catalogMatchForLine, refreshDraftLineMisc, setCatalogPartMisc } from "@/lib/misc-live";
import { computeTotals } from "@/lib/totals";
import { loadEstimateCostState } from "@/lib/cost-blocks-db";
import { readShopHourPricing } from "@/lib/hour-rates";
import { lineUpdateParams } from "@/lib/line-description";
import { managementMethodOf } from "@/lib/management-core";
import type {
  AttachmentMeta,
  ChangeOrder,
  DeskStats,
  Job,
  JobSummary,
  LineItem,
  PartList,
  ScheduleRow,
} from "@/lib/types";
import { ensurePartLists, loadPartLists } from "@/lib/part-lists-db";
import { requireTables } from "@/lib/schema-ready";
import { insertScheduleItem, removeScheduleItem } from "@/lib/section-schedule-core";
import { proposalShowOf } from "@/lib/estimate-sections-core";
import { ensureDefaultSection, listEstimateSections } from "@/lib/estimate-sections-db";
import { assertLineEditable } from "@/lib/part-lists-core";
import { assertEstimateLineAdd } from "@/lib/estimate-line-guard";

const statusZ = z.enum(JOB_STATUSES);
const changeStatusZ = z.enum(CHANGE_STATUSES);

let bizColsReady = false;

async function ensureBizColumns() {
  if (bizColsReady) return;
  const sql = await getSql();
  await requireTables(sql.query, ["projects"], "Estimates");
  bizColsReady = true;
}

// Disk copy beside the Postgres bytes. The directory is CROK_ATTACH_DIR or
// CROK_DATA_DIR/files, which the hardened service may write. A read-only
// filesystem is ignored; Postgres stays the record.
async function diskDir() {
  return attachmentDir();
}

async function writeDisk(key: string, buf: Buffer) {
  try {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const dir = await diskDir();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, key), buf);
  } catch {
    /* read-only fs — Postgres is the record */
  }
}

async function readDisk(key: string): Promise<Buffer | null> {
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const dir = await diskDir();
    return await readFile(join(dir, key));
  } catch {
    return null;
  }
}

async function removeDisk(key: string) {
  try {
    const { unlink } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const dir = await diskDir();
    await unlink(join(dir, key));
  } catch {
    /* already gone */
  }
}

type ProjectRow = {
  is_test?: boolean | null;
  id: number;
  year: number;
  seq: number;
  number: string;
  estimate_number?: string | null;
  name: string;
  client: string;
  crm_account_id?: string | null;
  description: string;
  bid_due?: string | Date | null;
  overhead_pct: number;
  profit_pct: number;
  tax_pct: number;
  tax_exempt: boolean;
  business_pct?: number;
  business_tabs?: string;
  overhead_mode?: string | null;
  overhead_amount?: number | null;
  profit_mode?: string | null;
  profit_amount?: number | null;
  business_mode?: string | null;
  business_amount?: number | null;
  business_from_sections?: boolean | null;
  tax_scope?: string | null;
  tax_material?: boolean | null;
  tax_labor?: boolean | null;
  labor_basis?: string | null;
  labor_profit_pct?: number | null;
  material_profit_pct?: number | null;
  misc_pct?: number | null;
  inhouse_method?: string | null;
  inhouse_pct?: number | null;
  field_method?: string | null;
  field_pct?: number | null;
  print_show_parts: boolean;
  print_show_notes: boolean;
  print_show_sigs: boolean;
  print_valid_days: number;
  terms_id: number | null;
  print_logo_id?: number | null;
  revised_from?: number | null;
  created_at: string;
  status: string;
  job_start: string | null;
  job_finish: string | null;
  pm_owner: string;
  pm_notes: string;
  bid_state?: string | null;
  source_estimate_id?: number | null;
  proposal_show?: string | null;
  /** Shop key. Estimates and Lists links both live under this id. */
  user_id?: string | null;
};

type LineRow = {
  id: number;
  project_id: number;
  section: string;
  part_number: string;
  description: string;
  qty: number;
  unit: string;
  unit_cost: number;
  sort_order: number;
  part_list_id?: number | null;
  line_notes?: string | null;
  purchased?: boolean | null;
  purchased_at?: string | Date | null;
  purchased_by?: string | null;
  estimate_section_id?: number | null;
  price_list?: string | null;
  eng_hours?: number | null;
  eng_ot_hours?: number | null;
  shop_hours?: number | null;
  su_db_hours?: number | null;
  su_db_ot_hours?: number | null;
  sb_hours?: number | null;
  sb_ot_hours?: number | null;
  shop_wire_hours?: number | null;
  misc_applies?: boolean | null;
  misc_base?: number | null;
  misc_resolved?: boolean | null;
};

type ChangeRow = {
  is_test?: boolean | null;
  id: number;
  project_id: number;
  number: string;
  title: string;
  amount: number;
  status: string;
  notes: string;
  created_at: string;
};

type SchedRow = {
  id: number;
  project_id: number;
  name: string;
  start_on: string | null;
  finish_on: string | null;
  pct: number;
  notes: string;
  estimate_section_id?: number | null;
};

function num(v: unknown): number {
  return Number(v) || 0;
}

/** ISO stamp for list sorting. Not shown on screen. */
function createdStamp(value: unknown): string | null {
  if (value == null || value === "") return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(time)) return String(value);
  return new Date(time).toISOString();
}

function mapLine(r: LineRow): LineItem {
  return {
    id: r.id,
    projectId: r.project_id,
    section: r.section,
    partNumber: r.part_number,
    description: r.description,
    qty: num(r.qty),
    unit: r.unit,
    unitCost: num(r.unit_cost),
    engHours: num(r.eng_hours),
    engOtHours: num(r.eng_ot_hours),
    shopHours: num(r.shop_hours),
    suDbHours: num(r.su_db_hours),
    suDbOtHours: num(r.su_db_ot_hours),
    sbHours: num(r.sb_hours),
    sbOtHours: num(r.sb_ot_hours),
    shopWireHours: num(r.shop_wire_hours),
    miscApplies: r.misc_applies === true,
    miscBase: r.misc_base == null || !Number.isFinite(Number(r.misc_base)) ? null : Number(r.misc_base),
    miscResolved: r.misc_resolved === true,
    sortOrder: r.sort_order,
    partListId: r.part_list_id == null ? null : Number(r.part_list_id),
    priceList: r.price_list?.trim() ? r.price_list.trim() : null,
    notes: r.line_notes ?? "",
    purchased: Boolean(r.purchased),
    purchasedAt: r.purchased_at ? new Date(r.purchased_at).toISOString() : null,
    purchasedBy: r.purchased_by ?? null,
    estimateSectionId: r.estimate_section_id == null ? null : Number(r.estimate_section_id),
  };
}

function mapChange(r: ChangeRow): ChangeOrder {
  return {
    id: r.id,
    projectId: r.project_id,
    number: r.number,
    title: r.title,
    amount: num(r.amount),
    status: (CHANGE_STATUSES.includes(r.status as ChangeStatus)
      ? r.status
      : "open") as ChangeStatus,
    notes: r.notes,
    createdAt: String(r.created_at),
    isTest: Boolean(r.is_test),
  };
}

function mapSched(r: SchedRow): ScheduleRow {
  return {
    id: r.id,
    projectId: r.project_id,
    name: r.name,
    startOn: r.start_on,
    finishOn: r.finish_on,
    pct: num(r.pct),
    notes: r.notes,
    estimateSectionId: r.estimate_section_id == null ? null : Number(r.estimate_section_id),
  };
}

type AttachRow = {
  id: number;
  filename: string;
  content_type: string;
  size: number;
  is_text: boolean;
  created_at: string;
};

function mapAttach(r: AttachRow): AttachmentMeta {
  return {
    id: r.id,
    filename: r.filename,
    contentType: r.content_type,
    size: num(r.size),
    isText: Boolean(r.is_text),
    createdAt: String(r.created_at),
  };
}

function mapJob(
  p: ProjectRow,
  items: LineItem[],
  changes: ChangeOrder[],
  schedule: ScheduleRow[],
  attachments: AttachmentMeta[] = [],
  partLists: PartList[] = [],
): Job {
  const job: Job = {
    id: p.id,
    isTest: Boolean(p.is_test),
    year: p.year,
    seq: p.seq,
    number: p.number,
    estimateNumber: p.estimate_number || null,
    name: p.name,
    client: p.client,
    clientText: p.client,
    crmAccountId: p.crm_account_id || null,
    description: p.description,
    bidDue: civilDate(p.bid_due),
    overheadPct: num(p.overhead_pct),
    profitPct: num(p.profit_pct),
    taxPct: num(p.tax_pct),
    taxExempt: Boolean(p.tax_exempt),
    businessPct: num(p.business_pct),
    businessTabs: parseBusinessTabs(p.business_tabs),
    overheadMode: p.overhead_mode === "fixed" ? "fixed" : "rate",
    overheadAmount: num(p.overhead_amount),
    profitMode: p.profit_mode === "fixed" ? "fixed" : "rate",
    profitAmount: num(p.profit_amount),
    businessMode: p.business_mode === "fixed" ? "fixed" : "rate",
    businessAmount: num(p.business_amount),
    businessFromSections: Boolean(p.business_from_sections),
    taxScope: p.tax_scope === "lines" ? "lines" : "subtotal",
    taxMaterial: p.tax_material !== false,
    taxLabor: Boolean(p.tax_labor),
    laborBasis: p.labor_basis === "hours" ? "hours" : "percent",
    laborProfitPct: p.labor_profit_pct == null ? null : num(p.labor_profit_pct),
    materialProfitPct: p.material_profit_pct == null ? null : num(p.material_profit_pct),
    miscPct: num(p.misc_pct),
    inhouseMethod: managementMethodOf(p.inhouse_method),
    inhousePct: num(p.inhouse_pct),
    fieldMethod: managementMethodOf(p.field_method),
    fieldPct: num(p.field_pct),
    printShowParts: Boolean(p.print_show_parts),
    printShowNotes: Boolean(p.print_show_notes),
    printShowSigs: Boolean(p.print_show_sigs),
    printValidDays: Math.max(1, num(p.print_valid_days) || 30),
    termsId: p.terms_id ? Number(p.terms_id) : null,
    printLogoId: p.print_logo_id ? Number(p.print_logo_id) : null,
    createdAt: String(p.created_at),
    status: (JOB_STATUSES.includes(p.status as JobStatus)
      ? p.status
      : "estimate") as JobStatus,
    jobStart: p.job_start,
    jobFinish: p.job_finish,
    pmOwner: p.pm_owner ?? "",
    pmNotes: p.pm_notes ?? "",
    bidState: p.bid_state === "published" || p.bid_state === "accepted" ? p.bid_state : "draft",
    sourceEstimateId: p.source_estimate_id == null ? null : Number(p.source_estimate_id),
    proposalShow: proposalShowOf(p.proposal_show),
    revisedFrom: null,
    items,
    partLists,
    changes,
    schedule,
    attachments,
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
  job.totals = computeTotals(job, items, changes);
  return job;
}

/**
 * Shop Settings copied onto a new estimate. An existing estimate is not touched
 * here. Open and print use the columns stored on that estimate.
 */
async function defaultsForNewEstimate(userId: string) {
  const prefs = await readPrintPrefs(userId);
  const sql = await getSql();
  const termsId =
    prefs.termsId ??
    (
      await sql<{ id: number }>`
        select id from terms_docs
        where user_id = ${userId} and is_default = true
        order by id limit 1
      `
    )[0]?.id ??
    null;
  const copied = copyShopEstimateDefaults({ ...prefs, termsId });
  try {
    const office = await sql<{ tax_pct: number }>`
      select tax_pct from office_locations
      where shop_id = ${userId} and active = true
      order by is_main desc, sort_order, id
      limit 1
    `;
    const rate = Number(office[0]?.tax_pct);
    if (Number.isFinite(rate)) copied.taxPct = rate;
  } catch {
    /* an office without a tax column keeps the shop rate */
  }
  return copied;
}

async function loadJob(
  userId: string,
  ref: string,
): Promise<Job> {
  const sql = await getSql();
  await prepareEstimates(sql, userId);
  await prepareTerms(userId);
  await ensureBizColumns();
  await ensurePartLists();
  const trimmed = (() => {
    try {
      return decodeURIComponent(ref).trim();
    } catch {
      return ref.trim();
    }
  })();
  let rows = await sql<ProjectRow>`
    select * from projects where user_id = ${userId} and number = ${trimmed} limit 1
  `;
  if (!rows[0]) {
    rows = await sql<ProjectRow>`
      select * from projects where user_id = ${userId} and estimate_number = ${trimmed} limit 1
    `;
  }
  if (!rows[0] && /^\d+$/.test(trimmed)) {
    rows = await sql<ProjectRow>`
      select * from projects where user_id = ${userId} and id = ${Number(trimmed)} limit 1
    `;
  }
  const p = rows[0];
  if (!p) throw new Error("Job not found");
  if ((p.status ?? "") === "estimate" && (p.bid_state ?? "draft") === "draft") {
    await refreshDraftLineMisc(sql.query, p.user_id || userId, p.id);
  }
  let items = await sql<LineRow>`
    select * from line_items
    where user_id = ${userId} and project_id = ${p.id}
    order by sort_order, id
  `;
  if (items.length === 0) {
    // Catalog import writes lines. A won copy refuses that write. The refusal
    // must not stop the record from opening when it simply has no lines yet.
    try {
      await importLinesForProject(sql, userId, p.id, p.number);
    } catch (err) {
      if (!(err instanceof EstimateLockError)) throw err;
    }
    items = await sql<LineRow>`
      select * from line_items
      where user_id = ${userId} and project_id = ${p.id}
      order by sort_order, id
    `;
  }
  const changes = await sql<ChangeRow>`
    select * from change_orders
    where user_id = ${userId} and project_id = ${p.id}
    order by id
  `;
  const schedule = await sql<SchedRow>`
    select * from schedule_items
    where user_id = ${userId} and project_id = ${p.id}
    order by id
  `;
  let attachments: AttachRow[] = [];
  try {
    attachments = await sql<AttachRow>`
      select id, filename, content_type, size, is_text, created_at
      from attachments
      where user_id = ${userId} and project_id = ${p.id}
      order by id
    `;
  } catch {
    attachments = [];
  }
  let shelf: AttachmentMeta[] = [];
  try {
    const rows = await listShopFilesForProject(userId, p.id);
    shelf = rows.map((file) => ({
      id: file.id,
      filename: file.filename,
      contentType: file.contentType,
      size: file.size,
      isText: isTextType(file.contentType),
      createdAt: file.createdAt,
      shelf: true,
      docClass: file.docClass,
      status: file.status,
      rev: file.rev,
    }));
  } catch {
    shelf = [];
  }
  const sections = await listEstimateSections(
    { query: (text, params) => sql.query(text, params) },
    p.id,
  );
  const sectionName = new Map(sections.map((section) => [section.id, section.name]));
  const job = mapJob(
    p,
    items.map(mapLine).map((item) => ({
      ...item,
      estimateSectionName: item.estimateSectionId == null ? null : (sectionName.get(item.estimateSectionId) ?? null),
    })),
    changes.map(mapChange),
    schedule.map(mapSched),
    [...attachments.map(mapAttach), ...shelf],
    await loadPartLists(userId, p.id),
  );
  job.sections = sections;
  // Links are written with estimateSetupShop, which is the shop id. A shop
  // estimate's user_id is that same shop id (the data owner). The signed-in
  // viewer's own id is not used, so a seat mismatch cannot miss the links
  // and fall back to another shop's imported rates.
  const rateShop = String(p.user_id ?? "").trim() || userId;
  const pricing = await readShopHourPricing(sql.query, rateShop, {
    projectId: p.id,
    bidState: p.bid_state,
  });
  job.hourRates = pricing.rates;
  job.hourAdjustments = pricing.adjustments;
  job.managementRates = pricing.management;
  const costState = await loadEstimateCostState(sql.query, {
    projectId: p.id,
    shopId: rateShop,
    status: p.status ?? null,
    bidState: p.bid_state ?? null,
    hourRates: pricing.rates,
    management: pricing.management,
  });
  job.costBlocks = costState.blocks;
  job.costRateChoices = costState.choices;
  job.pmHourDefaults = costState.pmDefaults;
  job.totals = computeTotals(job, job.items, job.changes);
  job.industry = await estimateIndustry(sql, userId, p);
  const fromId = Number(p.revised_from ?? 0);
  if (fromId) {
    try {
      const src = await sql<{ number: string; estimate_number: string | null }>`
        select number, estimate_number from projects where id = ${fromId} limit 1
      `;
      job.revisedFrom = src[0] ? src[0].estimate_number || src[0].number : null;
    } catch {
      job.revisedFrom = null;
    }
  }
  const liveClient = await linkedClientName(userId, job.crmAccountId ?? null);
  if (liveClient) job.client = liveClient;
  const office = await officeForProject(sql, userId, p.id, p.number);
  job.officeName = office.name;
  job.officeTimeZone = office.timeZone;
  return job;
}

async function clientNameMap(userId: string, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const out = new Map<string, string>();
  if (!wanted.length) return out;
  try {
    const sql = await getSql();
    const shopId = await shopIdFor(userId);
    const rows = await sql.query<{ id: string; name: string }>(
      `select id::text as id, name from crm_accounts where shop_id = $1 and id = any($2::uuid[])`,
      [shopId, wanted],
    );
    for (const row of rows) if (row.name?.trim()) out.set(row.id, row.name.trim());
  } catch {
    /* CRM is not on this database yet, or the link column is not there. */
  }
  return out;
}

/** CRM name for a linked account in this data owner's shop. The stored text stays if it is missing. */
async function linkedClientName(userId: string, accountId: string | null): Promise<string | null> {
  if (!accountId) return null;
  try {
    const sql = await getSql();
    const shopId = await shopIdFor(userId);
    const rows = await sql.query<{ name: string }>(
      `select name from crm_accounts where id = $1::uuid and shop_id = $2 limit 1`,
      [accountId, shopId],
    );
    const name = rows[0]?.name?.trim();
    return name || null;
  } catch {
    return null;
  }
}

/**
 * Industry already stored for this estimate, if any. Projects have no industry
 * column; a linked field job is the record. A missing table leaves it blank.
 */
async function estimateIndustry(
  sql: Awaited<ReturnType<typeof getSql>>,
  userId: string,
  p: ProjectRow,
): Promise<string> {
  const onRow = String((p as { industry?: string | null }).industry ?? "").trim();
  if (onRow) return onRow;
  const estimateNumber = (p.estimate_number ?? "").trim();
  try {
    const shopId = await shopIdFor(userId);
    const rows = await sql<{ industry: string }>`
      select industry from field_jobs
      where (
        source_project_id = ${p.id}
        or (
          source_ref <> ''
          and (
            source_ref = ${p.number}
            or (${estimateNumber} <> '' and source_ref = ${estimateNumber})
          )
        )
      )
      and (shop_id = ${shopId} or user_id = ${userId} or user_id = ${shopId})
      order by id desc
      limit 1
    `;
    return String(rows[0]?.industry ?? "").trim();
  } catch {
    return "";
  }
}

/**
 * The field office that owns this estimate job, if one is linked.
 * The field job has to be on this shop. The estimate id beats a shared number.
 * Missing tables or columns leave the schedule unlabeled. Dates stay civil dates.
 */
async function officeForProject(
  sql: Awaited<ReturnType<typeof getSql>>,
  userId: string,
  projectId: number,
  number: string,
): Promise<{ name: string; timeZone: string }> {
  try {
    const shopId = await shopIdFor(userId);
    return await lookupJobOffice((text, params) => sql.query(text, params), projectId, number, shopId);
  } catch {
    return { name: "", timeZone: "" };
  }
}


export const readyLine = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    return { body: READY_LINES[Math.floor(Math.random() * READY_LINES.length)] };
  });

export const deskStats = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .handler(async ({ context }): Promise<DeskStats> => {
    const sql = await getSql();
    const rows = await sql<{ status: string; n: number; revised: number }>`
      select status, count(*)::int as n
      from projects
      where user_id = ${context.userId}
      group by status
    `;
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.status] = num(r.n);

    const active = await sql<{ id: number }>`
      select id from projects where user_id = ${context.userId} and status = 'active'
    `;
    let activeRevised = 0;
    let outstandingChanges = 0;
    for (const row of active) {
      const job = await loadJob(context.userId, String(row.id));
      activeRevised = money(activeRevised + job.totals.revised);
      outstandingChanges = money(
        outstandingChanges +
          job.changes
            .filter((c) => c.status === "open")
            .reduce((s, c) => s + c.amount, 0),
      );
    }
    return {
      estimates: counts.estimate ?? 0,
      won: counts.won ?? 0,
      active: counts.active ?? 0,
      closed: counts.closed ?? 0,
      activeRevised,
      outstandingChanges,
    };
  });

function wantedStatuses(status: string | undefined, whenMissing: string): string[] {
  const raw = status ?? whenMissing;
  if (raw === "all" || raw === "") return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const listJobs = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        status: z.string().optional(),
        limit: z.number().optional(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ context, data }): Promise<JobSummary[]> => {
    const wanted = wantedStatuses(data.status, "won,active");
    const cap = Math.min(Math.max(data.limit ?? 200, 1), 2000);
    const sql = await getSql();
    await prepareEstimates(sql, context.userId);
    const rows = await readProjectList<ProjectRow>((text, params) => sql.query(text, params), {
      userId: context.userId,
      statuses: wanted,
      like: null,
      limit: cap,
    });
    const names = await clientNameMap(context.userId, rows.map((p) => p.crm_account_id));
    const out: JobSummary[] = [];
    for (const p of rows) {
      const st = (p.status || "estimate") as JobStatus;
      if (wanted.length && !wanted.includes(st)) continue;
      out.push({
        number: p.number,
        name: p.name,
        client: (p.crm_account_id && names.get(p.crm_account_id)) || p.client,
        status: JOB_STATUSES.includes(st) ? st : "estimate",
        year: p.year,
        pmOwner: p.pm_owner ?? "",
        isTest: Boolean(p.is_test),
        estimateNumber: p.estimate_number || null,
        createdAt: createdStamp(p.created_at),
        bidState: p.bid_state === "published" || p.bid_state === "accepted" ? p.bid_state : "draft",
      });
    }
    return out;
  });

export const searchJobs = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) =>
    z.object({ q: z.string(), limit: z.number().optional(), status: z.string().optional() }).parse(input),
  )
  .handler(async ({ context, data }): Promise<JobSummary[]> => {
    const q = data.q.trim();
    if (q.length < 1) return [];
    const like = `%${q}%`;
    const wanted = wantedStatuses(data.status, "");
    const sql = await getSql();
    await prepareEstimates(sql, context.userId);
    const rows = await readProjectList<ProjectRow>((text, params) => sql.query(text, params), {
      userId: context.userId,
      statuses: wanted,
      like,
      limit: data.limit ?? 40,
    });
    return rows.flatMap((p) => {
      const st = (p.status || "estimate") as JobStatus;
      const status = (JOB_STATUSES.includes(st) ? st : "estimate") as JobStatus;
      if (wanted.length && !wanted.includes(status)) return [];
      return [{
        number: p.number,
        name: p.name,
        client: p.client,
        status,
        year: p.year,
        pmOwner: p.pm_owner ?? "",
        isTest: Boolean(p.is_test),
        estimateNumber: p.estimate_number || null,
        createdAt: createdStamp(p.created_at),
        bidState: p.bid_state === "published" || p.bid_state === "accepted" ? p.bid_state : "draft",
      }];
    });
  });

export const getJob = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string() }).parse(input))
  .handler(async ({ context, data }) => loadJob(context.userId, data.ref));

export const createJob = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        name: z.string().optional(),
        client: z.string().optional(),
        description: z.string().optional(),
        bidDue: z.string().max(40).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const description = data.description?.trim() ?? "";
    const created = assertNewEstimate(data);
    const sql = await getSql();
    await prepareEstimates(sql, context.userId);
    await prepareTerms(context.userId);
    await ensureBizColumns();
    const year = estimateYear();
    const prefs = await defaultsForNewEstimate(context.userId);
    const termsId = prefs.termsId;
    // One shop counter, then the unique (user_id, number) index. A clash takes the next number.
    const number = await takeNextNumber(async () => {
      const taken = await allocateEstimateNumber(context.userId, context.actorUserId, year);
      const made = await sql<{ id: number }>`
      insert into projects (
        user_id, year, seq, number, name, client, description, bid_due,
        overhead_pct, profit_pct, tax_pct, tax_exempt,
        business_pct, business_tabs,
        overhead_mode, overhead_amount, profit_mode, profit_amount,
        business_mode, business_amount, business_from_sections,
        tax_scope, tax_material, tax_labor,
        labor_basis, labor_profit_pct, material_profit_pct, misc_pct,
        print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
        terms_id, print_logo_id, created_by
      )
      values (
        ${context.userId}, ${year}, ${taken.seq}, ${taken.number},
        ${created.name}, ${created.client}, ${description}, ${created.bidDue},
        ${prefs.overheadPct}, ${prefs.profitPct}, ${prefs.taxPct}, ${prefs.taxExempt},
        ${prefs.businessPct || 0}, ${JSON.stringify(parseBusinessTabs(prefs.businessTabs))},
        ${prefs.overheadMode === "fixed" ? "fixed" : "rate"}, ${prefs.overheadAmount || 0},
        ${prefs.profitMode === "fixed" ? "fixed" : "rate"}, ${prefs.profitAmount || 0},
        ${prefs.businessMode === "fixed" ? "fixed" : "rate"}, ${prefs.businessAmount || 0},
        true, 'lines', ${prefs.taxMaterial !== false}, ${prefs.taxLabor === true},
        ${prefs.laborBasis === "hours" ? "hours" : "percent"},
        ${prefs.laborProfitPct ?? prefs.profitPct},
        ${prefs.materialProfitPct ?? prefs.profitPct},
        ${prefs.miscPct ?? DEFAULT_MISC_PCT},
        ${prefs.printShowParts}, ${prefs.printShowNotes}, ${prefs.printShowSigs},
        ${prefs.printValidDays}, ${termsId}, ${prefs.printLogoId}, ${context.actorUserId}
      )
      on conflict (user_id, number) do nothing
      returning id
    `;
      return made[0] ? taken.number : null;
    });
    await noteChange(
      context.actorUserId,
      "estimate",
      `{who} opened estimate ${number} ${created.name}.`,
    );
    return loadJob(context.userId, number);
  });

export const patchJob = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string(),
        status: statusZ.optional(),
        jobStart: z.string().nullable().optional(),
        jobFinish: z.string().nullable().optional(),
        pmOwner: z.string().optional(),
        pmNotes: z.string().optional(),
        name: z.string().optional(),
        client: z.string().optional(),
        crmAccountId: z.string().uuid().nullable().optional(),
        description: z.string().optional(),
        bidDue: z.string().max(40).nullable().optional(),
        overheadPct: z.number().optional(),
        profitPct: z.number().optional(),
        taxPct: z.number().optional(),
        taxExempt: z.boolean().optional(),
        businessPct: z.number().optional(),
        businessTabs: z.array(z.string()).optional(),
        overheadMode: z.enum(["rate", "fixed"]).optional(),
        overheadAmount: z.number().optional(),
        profitMode: z.enum(["rate", "fixed"]).optional(),
        profitAmount: z.number().optional(),
        businessMode: z.enum(["rate", "fixed"]).optional(),
        businessAmount: z.number().optional(),
        businessFromSections: z.boolean().optional(),
        taxScope: z.enum(["subtotal", "lines"]).optional(),
        taxMaterial: z.boolean().optional(),
        taxLabor: z.boolean().optional(),
        laborBasis: z.enum(["percent", "hours"]).optional(),
        laborProfitPct: z.number().nullable().optional(),
        materialProfitPct: z.number().nullable().optional(),
        miscPct: z.number().optional(),
        inhouseMethod: z.enum(["hour", "material", "labor", "both"]).optional(),
        inhousePct: z.number().min(0).optional(),
        fieldMethod: z.enum(["hour", "material", "labor", "both"]).optional(),
        fieldPct: z.number().min(0).optional(),
        printShowParts: z.boolean().optional(),
        printShowNotes: z.boolean().optional(),
        printShowSigs: z.boolean().optional(),
        printValidDays: z.number().optional(),
        termsId: z.number().nullable().optional(),
        printLogoId: z.number().nullable().optional(),
        proposalShow: z.enum(["lump", "section", "itemized"]).optional(),
        industry: z.string().trim().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    const markWon = data.status === "won" && (job.status === "estimate" || job.status === "won");
    const onlyProposalShow = Object.entries(data).every(([key, value]) => key === "ref" || key === "proposalShow" || value === undefined) && data.proposalShow != null;
    if (onlyProposalShow && (job.status === "estimate" || wonCopyIsLocked(job.status))) {
      if (!proposalDisplayEditable(job.status, job.bidState)) assertProposalEditable(job.status, job.bidState);
      const sql = await getSql();
      await sql`
        update projects set proposal_show = ${data.proposalShow}
        where id = ${job.id} and user_id = ${context.userId}
      `;
      return loadJob(context.userId, job.number);
    }
    if (!markWon) assertProposalEditable(job.status, job.bidState);
    if (!markWon && job.status !== "estimate" && data.status === "estimate") {
      throw new Error("A job stays a job.");
    }
    const sql = await getSql();
    const status = data.status ?? job.status;
    if (job.status === "estimate" && status !== "estimate") {
      const shopId = await shopIdFor(context.actorUserId);
      const { assertContractReviewForProject } = await import("@/lib/contract-review-store");
      const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as Query;
      await assertContractReviewForProject(q, shopId, job.id);
    }
    if (markWon) {
      const industry = data.industry?.trim() ?? "";
      if (job.status === "estimate" && !industry) throw new Error("Pick an industry.");
      const result = await acceptEstimateOnce({
        userId: context.userId,
        actorUserId: context.actorUserId,
        projectId: job.id,
        industry: industry || undefined,
        name: job.name,
        client: job.client,
      });
      if (!result.already) {
        await noteChange(
          context.actorUserId,
          "job",
          `{who} marked estimate ${result.estimateNumber} won. Job ${result.jobNumber} opened.`,
        );
      }
      return loadJob(context.userId, result.jobNumber);
    }
    const jobStart = data.jobStart === undefined ? job.jobStart : data.jobStart;
    const jobFinish = data.jobFinish === undefined ? job.jobFinish : data.jobFinish;
    const pmOwner = data.pmOwner ?? job.pmOwner;
    const pmNotes = data.pmNotes ?? job.pmNotes;
    const name = data.name !== undefined ? data.name.trim() : job.name;
    const client = data.client !== undefined ? data.client.trim() : job.clientText;
    let crmAccountId = job.crmAccountId;
    if (data.crmAccountId !== undefined) {
      if (data.crmAccountId === null) {
        crmAccountId = null;
      } else {
        const shopId = await shopIdFor(context.actorUserId);
        const linked = await sql.query<{ id: string }>(
          `select id::text as id from crm_accounts where id = $1::uuid and shop_id = $2 limit 1`,
          [data.crmAccountId, shopId],
        );
        if (!linked[0]) throw new Error("That client is not on this shop.");
        crmAccountId = linked[0].id;
      }
    }
    const description = data.description ?? job.description;
    const bidDue = estimateDueForSave(job.bidDue, data.bidDue);
    const overheadPct = data.overheadPct ?? job.overheadPct;
    const profitPct = data.profitPct ?? job.profitPct;
    const taxPct = data.taxPct ?? job.taxPct;
    const taxExempt = data.taxExempt ?? job.taxExempt;
    const businessPct = data.businessPct ?? job.businessPct;
    const businessTabs = data.businessTabs
      ? parseBusinessTabs(data.businessTabs)
      : job.businessTabs;
    const overheadMode = data.overheadMode ?? job.overheadMode ?? "rate";
    const overheadAmount = data.overheadAmount ?? job.overheadAmount ?? 0;
    const profitMode = data.profitMode ?? job.profitMode ?? "rate";
    const profitAmount = data.profitAmount ?? job.profitAmount ?? 0;
    const businessMode = data.businessMode ?? job.businessMode ?? "rate";
    const businessAmount = data.businessAmount ?? job.businessAmount ?? 0;
    const businessFromSections = data.businessFromSections ?? job.businessFromSections ?? false;
    const taxScope = data.taxScope ?? job.taxScope ?? "subtotal";
    const taxMaterial = data.taxMaterial ?? job.taxMaterial ?? true;
    const taxLabor = data.taxLabor ?? job.taxLabor ?? false;
    const laborBasis = data.laborBasis ?? job.laborBasis ?? "percent";
    const laborProfitPct = data.laborProfitPct === undefined ? (job.laborProfitPct ?? null) : data.laborProfitPct;
    const materialProfitPct = data.materialProfitPct === undefined ? (job.materialProfitPct ?? null) : data.materialProfitPct;
    const miscPct = data.miscPct === undefined ? (job.miscPct ?? 0) : data.miscPct;
    const inhouseMethod = data.inhouseMethod ?? job.inhouseMethod ?? "hour";
    const inhousePct = data.inhousePct === undefined ? (job.inhousePct ?? 0) : data.inhousePct;
    const fieldMethod = data.fieldMethod ?? job.fieldMethod ?? "hour";
    const fieldPct = data.fieldPct === undefined ? (job.fieldPct ?? 0) : data.fieldPct;
    const printShowParts = data.printShowParts ?? job.printShowParts;
    const printShowNotes = data.printShowNotes ?? job.printShowNotes;
    const printShowSigs = data.printShowSigs ?? job.printShowSigs;
    const printValidDays = data.printValidDays ?? job.printValidDays;
    const termsId = data.termsId === undefined ? job.termsId : data.termsId;
    const printLogoId = data.printLogoId === undefined ? job.printLogoId : data.printLogoId;
    const proposalShow = data.proposalShow ?? job.proposalShow ?? "itemized";
    await sql`
      update projects set
        status = ${status},
        job_start = ${jobStart},
        job_finish = ${jobFinish},
        pm_owner = ${pmOwner},
        pm_notes = ${pmNotes},
        name = ${name},
        client = ${client},
        crm_account_id = ${crmAccountId},
        description = ${description},
        bid_due = ${bidDue},
        overhead_pct = ${overheadPct},
        profit_pct = ${profitPct},
        tax_pct = ${taxPct},
        tax_exempt = ${taxExempt},
        business_pct = ${businessPct},
        business_tabs = ${JSON.stringify(businessTabs)},
        overhead_mode = ${overheadMode},
        overhead_amount = ${overheadAmount},
        profit_mode = ${profitMode},
        profit_amount = ${profitAmount},
        business_mode = ${businessMode},
        business_amount = ${businessAmount},
        business_from_sections = ${businessFromSections},
        tax_scope = ${taxScope},
        tax_material = ${taxMaterial},
        tax_labor = ${taxLabor},
        labor_basis = ${laborBasis === "hours" ? "hours" : "percent"},
        labor_profit_pct = ${laborProfitPct},
        material_profit_pct = ${materialProfitPct},
        misc_pct = ${miscPct},
        inhouse_method = ${inhouseMethod},
        inhouse_pct = ${inhousePct},
        field_method = ${fieldMethod},
        field_pct = ${fieldPct},
        print_show_parts = ${printShowParts},
        print_show_notes = ${printShowNotes},
        print_show_sigs = ${printShowSigs},
        print_valid_days = ${printValidDays},
        terms_id = ${termsId},
        print_logo_id = ${printLogoId},
        proposal_show = ${proposalShow}
      where id = ${job.id} and user_id = ${context.userId}
    `;
    if (data.bidDue !== undefined) {
      const { syncEstimateBidDue } = await import("@/lib/contract-review-store");
      await syncEstimateBidDue((text, params) => sql.query(text, params), job.id, bidDue);
    }
    const record = job.status === "estimate" ? "estimate" : "job";
    await noteChange(
      context.actorUserId,
      record,
      data.status
        ? `{who} set ${record} ${job.number} to ${data.status}.`
        : `{who} updated ${record} ${job.number}.`,
    );
    return loadJob(context.userId, job.number);
  });

export const addLine = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string(),
        section: z.string().default("Labor"),
        partNumber: z.string().optional(),
        description: z.string().min(1),
        qty: z.number(),
        unit: z.string().default("ea"),
        unitCost: z.number(),
        estimateSectionId: z.number().nullable().optional(),
        priceList: z.string().max(120).nullable().optional(),
        engHours: z.number().optional(),
        engOtHours: z.number().optional(),
        shopHours: z.number().optional(),
        suDbHours: z.number().optional(),
        suDbOtHours: z.number().optional(),
        sbHours: z.number().optional(),
        sbOtHours: z.number().optional(),
        shopWireHours: z.number().optional(),
        editedHours: z.array(z.string().max(40)).max(8).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const partNumber = (data.partNumber ?? "").trim();
    const priced = await resolveAddedCatalogLine((text: string, params?: unknown[]) => sql.query(text, params ?? []), {
      shopId,
      section: data.section,
      partNumber,
      description: data.description.trim(),
      unitCost: data.unitCost,
      priceList: data.priceList,
      sentHours: {
        engHours: data.engHours,
        engOtHours: data.engOtHours,
        shopHours: data.shopHours,
        suDbHours: data.suDbHours,
        suDbOtHours: data.suDbOtHours,
        sbHours: data.sbHours,
        sbOtHours: data.sbOtHours,
        shopWireHours: data.shopWireHours,
      },
      editedHours: data.editedHours ?? [],
      miscPct: job.miscPct,
      priceFrom: "sent",
    });
    const description = priced.description;
    const unitCost = priced.unitCost;
    const priceList = priced.priceList ?? "";
    const lineHours = priced.hours;
    await assertEstimateLineAdd(
      (text, params) => sql.query(text, params),
      shopId,
      job.id,
      {
        section: data.section,
        description,
        partNumber,
        unitCost,
        qty: data.qty,
      },
    );
    const lineMisc = { applies: priced.miscApplies, base: priced.miscBase };
    const sort = job.items.length
      ? Math.max(...job.items.map((i) => i.sortOrder)) + 1
      : 0;
    const sectionId = data.estimateSectionId
      ?? await ensureDefaultSection(
        { query: (text, params) => sql.query(text, params) },
        context.userId,
        job.id,
        data.section,
      );
    await sql`
      insert into line_items
        (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id, price_list, eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours, misc_applies, misc_base)
      values (
        ${context.userId}, ${job.id}, ${data.section}, ${partNumber},
        ${description}, ${data.qty}, ${data.unit}, ${unitCost}, ${sort}, ${sectionId},
        ${priceList || null},
        ${lineHours.engHours}, ${lineHours.engOtHours}, ${lineHours.shopHours}, ${lineHours.suDbHours},
        ${lineHours.suDbOtHours}, ${lineHours.sbHours}, ${lineHours.sbOtHours}, ${lineHours.shopWireHours},
        ${lineMisc.applies}, ${lineMisc.base}
      )
    `;
    await noteChange(
      context.actorUserId,
      "estimate",
      `{who} added a ${data.section} line on estimate ${job.number}.`,
    );
    return loadJob(context.userId, job.number);
  });

export const updateLine = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string(),
        id: z.number(),
        section: z.string().optional(),
        partNumber: z.string().optional(),
        description: z.string().optional(),
        qty: z.number().optional(),
        unit: z.string().optional(),
        unitCost: z.number().optional(),
        estimateSectionId: z.number().nullable().optional(),
        engHours: z.number().optional(),
        engOtHours: z.number().optional(),
        shopHours: z.number().optional(),
        suDbHours: z.number().optional(),
        suDbOtHours: z.number().optional(),
        sbHours: z.number().optional(),
        sbOtHours: z.number().optional(),
        shopWireHours: z.number().optional(),
        miscApplies: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const line = job.items.find((i) => i.id === data.id);
    if (!line) throw new Error("Line not found");
    if (
      data.estimateSectionId != null &&
      !(job.sections ?? []).some((section) => section.id === data.estimateSectionId)
    ) {
      throw new Error("Section not found");
    }
    assertLineEditable(line);
    const sql = await getSql();
    const miscEdit = data.miscApplies !== undefined && data.miscApplies !== (line.miscApplies === true);
    const shopId = await shopIdFor(context.userId);
    let catalogPart: { id: number; isAssembly: boolean } | null = null;
    if (miscEdit) {
      await assertCanEditMiscFlag(context.actorUserId);
      catalogPart = await catalogMatchForLine(
        (text, params) => sql.query(text, params),
        shopId,
        line.partNumber,
      );
      if (catalogPart?.isAssembly) throw new Error("MISC on an assembly follows its parts.");
    }
    // Each flag is false when that field was not sent. The stored column
    // stays, including a description the person already corrected. Hours
    // do not write the catalog, part, or imported text back onto the line.
    await sql.query(
      `update line_items set
        section = case when $1::boolean then $2 else section end,
        part_number = case when $3::boolean then $4 else part_number end,
        description = case when $5::boolean then $6 else description end,
        qty = case when $7::boolean then $8 else qty end,
        unit = case when $9::boolean then $10 else unit end,
        unit_cost = case when $11::boolean then $12 else unit_cost end,
        estimate_section_id = case when $13::boolean then $14 else estimate_section_id end,
        eng_hours = case when $15::boolean then $16 else eng_hours end,
        eng_ot_hours = case when $17::boolean then $18 else eng_ot_hours end,
        shop_hours = case when $19::boolean then $20 else shop_hours end,
        su_db_hours = case when $21::boolean then $22 else su_db_hours end,
        su_db_ot_hours = case when $23::boolean then $24 else su_db_ot_hours end,
        sb_hours = case when $25::boolean then $26 else sb_hours end,
        sb_ot_hours = case when $27::boolean then $28 else sb_ot_hours end,
        shop_wire_hours = case when $29::boolean then $30 else shop_wire_hours end,
        misc_applies = case when $31::boolean then $32 else misc_applies end
      where id = $33 and user_id = $34 and project_id = $35
        and purchased = false`,
      lineUpdateParams(data, line.id, context.userId, job.id),
    );
    if (miscEdit && data.miscApplies !== undefined) {
      if (catalogPart && !catalogPart.isAssembly) {
        await setCatalogPartMisc((text, params) => sql.query(text, params), shopId, catalogPart.id, data.miscApplies);
        await writeMiscFlagAudit((text, params) => sql.query(text, params), {
          shopId,
          actorId: context.actorUserId,
          target: "part",
          targetId: catalogPart.id,
          oldValue: line.miscApplies === true,
          newValue: data.miscApplies,
        });
        await refreshDraftLineMisc(sql.query, shopId);
      }
      await writeMiscFlagAudit((text, params) => sql.query(text, params), {
        shopId,
        actorId: context.actorUserId,
        target: "line",
        targetId: line.id,
        oldValue: line.miscApplies === true,
        newValue: data.miscApplies,
      });
    }
    await noteChange(context.actorUserId, "estimate", `{who} edited a line on estimate ${job.number}.`);
    return loadJob(context.userId, job.number);
  });

export const deleteLine = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    assertLineEditable(job.items.find((i) => i.id === data.id));
    const sql = await getSql();
    await sql`
      delete from line_items
      where id = ${data.id} and user_id = ${context.userId} and project_id = ${job.id}
        and purchased = false
    `;
    await noteChange(context.actorUserId, "estimate", `{who} removed a line from estimate ${job.number}.`);
    return loadJob(context.userId, job.number);
  });

export const addChange = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string(),
        title: z.string().min(1),
        amount: z.number(),
        status: changeStatusZ.optional(),
        notes: z.string().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    const sql = await getSql();
    const n = job.changes.length + 1;
    const number = `CO-${String(n).padStart(3, "0")}`;
    await sql`
      insert into change_orders
        (user_id, project_id, number, title, amount, status, notes)
      values (
        ${context.userId}, ${job.id}, ${number}, ${data.title.trim()},
        ${data.amount}, ${data.status ?? "open"}, ${data.notes ?? ""}
      )
    `;
    await noteChange(context.actorUserId, "estimate", `{who} added change ${number} on estimate ${job.number}.`);
    return loadJob(context.userId, job.number);
  });

export const deleteChange = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    const sql = await getSql();
    await sql`
      delete from change_orders
      where id = ${data.id} and user_id = ${context.userId} and project_id = ${job.id}
    `;
    await noteChange(context.actorUserId, "estimate", `{who} removed a change order from estimate ${job.number}.`);
    return loadJob(context.userId, job.number);
  });

export const addSchedule = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        ref: z.string(),
        name: z.string().min(1),
        startOn: z.string().nullable().optional(),
        finishOn: z.string().nullable().optional(),
        pct: z.number().optional(),
        notes: z.string().optional(),
        estimateSectionId: z.number().int().positive().nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    const sectionId = data.estimateSectionId ?? null;
    if (sectionId != null) assertProposalEditable(job.status, job.bidState);
    const sql = await getSql();
    await insertScheduleItem((text, params) => sql.query(text, params), {
      userId: context.userId,
      projectId: job.id,
      name: data.name,
      startOn: data.startOn ?? null,
      finishOn: data.finishOn ?? null,
      pct: data.pct ?? 0,
      notes: data.notes ?? "",
      estimateSectionId: sectionId,
    });
    await noteChange(context.actorUserId, "estimate", `{who} added schedule ${data.name.trim()} on estimate ${job.number}.`);
    return loadJob(context.userId, job.number);
  });

export const deleteSchedule = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    const row = job.schedule.find((item) => item.id === data.id);
    if (row?.estimateSectionId != null) assertProposalEditable(job.status, job.bidState);
    const sql = await getSql();
    await removeScheduleItem((text, params) => sql.query(text, params), {
      userId: context.userId,
      projectId: job.id,
      id: data.id,
    });
    await noteChange(context.actorUserId, "estimate", `{who} removed a schedule row from estimate ${job.number}.`);
    return loadJob(context.userId, job.number);
  });

const MAX_ATTACHMENT_BYTES = SHELF_FILE_MAX_BYTES;

function isTextType(ct: string): boolean {
  return (
    ct.startsWith("text/") ||
    ct === "application/json" ||
    ct === "application/xml"
  );
}

export async function attachToJob(
  userId: string,
  projectId: number,
  jobNumber: string,
  filename: string,
  contentType: string,
  buf: Buffer,
): Promise<void> {
  if (!buf.length || buf.length > MAX_ATTACHMENT_BYTES) return;
  await storeShopFile({
    userId,
    filename,
    contentType,
    bytes: buf,
    docClass: "Record",
    projectId,
    maxBytes: MAX_ATTACHMENT_BYTES,
    home: `estimate ${jobNumber}`,
    keepOnAcceptedJob: true,
  });
}

function bytesToBase64(data: unknown): string {
  if (data == null) return "";
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) {
    return data.toString("base64");
  }
  if (data instanceof Uint8Array) return Buffer.from(data).toString("base64");
  if (typeof data === "string") {
    if (data.startsWith("\\x")) {
      return Buffer.from(data.slice(2), "hex").toString("base64");
    }
    return Buffer.from(data, "binary").toString("base64");
  }
  throw new Error("Could not read file");
}

export const addAttachment = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => {
    if (typeof FormData !== "undefined" && input instanceof FormData) {
      const ref = String(input.get("ref") ?? "");
      const file = input.get("file");
      if (!ref) throw new Error("Missing job");
      if (!(file instanceof Blob)) throw new Error("Select a file");
      return { kind: "form" as const, ref, file };
    }
    const parsed = z
      .object({
        ref: z.string(),
        filename: z.string().min(1),
        contentType: z.string().optional(),
        base64: z.string().min(1),
      })
      .parse(input);
    return { kind: "json" as const, ...parsed };
  })
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    let filename = "file";
    let contentType = "application/octet-stream";
    let buf: Buffer;
    if (data.kind === "form") {
      filename =
        ("name" in data.file ? String(data.file.name) : "file")
          .replace(/[/\\]/g, "")
          .slice(0, 180) || "file";
      contentType = data.file.type || "application/octet-stream";
      buf = Buffer.from(await data.file.arrayBuffer());
    } else {
      filename = data.filename.replace(/[/\\]/g, "").slice(0, 180) || "file";
      contentType = data.contentType || "application/octet-stream";
      buf = Buffer.from(data.base64, "base64");
    }
    if (buf.length > MAX_ATTACHMENT_BYTES) {
      throw new Error("File is over 100 MB");
    }
    if (buf.length > requestMaxBytes()) {
      throw new Error("That file is too big for one request. Large files are sent in pieces.");
    }
    await storeShopFile({
      userId: context.userId,
      filename,
      contentType,
      bytes: buf,
      docClass: "Record",
      projectId: job.id,
      maxBytes: MAX_ATTACHMENT_BYTES,
      home: `estimate ${job.number}`,
    });
    return loadJob(context.userId, job.number);
  });

export const finishShelfUpload = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(1).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const assembled = await readOwnedUpload(context.userId, data.id);
    if (assembled.kind !== "shelf") throw new Error("Upload not found");
    const job = await loadJob(context.userId, assembled.ref);
    assertProposalEditable(job.status, job.bidState);
    await storeShopFile({
      userId: context.userId,
      filename: assembled.filename,
      contentType: assembled.contentType || "application/octet-stream",
      bytes: assembled.buf,
      docClass: "Record",
      projectId: job.id,
      maxBytes: MAX_ATTACHMENT_BYTES,
      home: `estimate ${job.number}`,
    });
    await discardUpload(context.userId, data.id);
    return loadJob(context.userId, job.number);
  });

export const getAttachment = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number(), shelf: z.boolean().optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    if (data.shelf) {
      const file = await readOwnedShelf(context.userId, job.id, data.id);
      return {
        filename: file.filename,
        contentType: file.contentType,
        base64: file.bytes.toString("base64"),
      };
    }
    const sql = await getSql();
    const rows = await sql<{
      filename: string;
      content_type: string;
      data: unknown;
      storage_key: string | null;
    }>`
      select filename, content_type, data, storage_key from attachments
      where id = ${data.id} and user_id = ${context.userId} and project_id = ${job.id}
      limit 1
    `;
    const row = rows[0];
    if (!row) throw new Error("File not found");
    let base64 = "";
    if (row.storage_key) {
      const disk = await readDisk(row.storage_key);
      if (disk) base64 = disk.toString("base64");
    }
    if (!base64) base64 = bytesToBase64(row.data);
    if (!base64) throw new Error("File not found");
    return {
      filename: row.filename,
      contentType: row.content_type,
      base64,
    };
  });

export const deleteAttachment = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number(), shelf: z.boolean().optional(), grantId: z.string().max(80).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJob(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const scope = `${data.ref}:${data.id}:${data.shelf ? "shelf" : "file"}`;
    await inShopTransaction(async (q) => {
      await commitMajorStep(
        q,
        context.actorUserId,
        "attachment.delete",
        data.grantId ?? "",
        process.env,
        scope,
        async () => {
          if (data.shelf) {
            await removeShopFile(context.userId, data.id);
            return;
          }
          const rows = await q<{ storage_key: string | null }>(
            `select storage_key from attachments where id = $1 and user_id = $2 and project_id = $3 limit 1`,
            [data.id, context.userId, job.id],
          );
          if (rows[0]?.storage_key) await removeDisk(rows[0].storage_key);
          await q(
            `delete from attachments where id = $1 and user_id = $2 and project_id = $3`,
            [data.id, context.userId, job.id],
          );
        },
      );
    });
    await noteChange(context.actorUserId, "file", `{who} removed a file from estimate ${job.number}.`);
    return loadJob(context.userId, job.number);
  });

/** Server-side job load for sibling modules (part lists). */
export const loadJobForUser = loadJob;
