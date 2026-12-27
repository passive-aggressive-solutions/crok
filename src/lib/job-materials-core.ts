import { shopUserIds, type Query } from "./accounting-core.ts";
import { moneyInput } from "./money.ts";
import { customLevelRule, isLegacyPurchase, loadApprovalLevels } from "./approval-levels.ts";
import { approvalRule, isApprovalAdmin, cleanReason, ApprovalError, type Approver } from "./approvals-core.ts";
import { zeroCostCopyWarning } from "./estimate-line-guard.ts";
import { isLaborSection, receiptPickable, RECEIPT_TBD_MESSAGE } from "./job-guard-core.ts";
import { requestTotal } from "./math-invariants.ts";

/**
 * Job materials, cost codes and purchasing (migration 0046).
 *
 * A job keeps a read-only copy of the estimate it opened from (job_estimate_lines). People copy
 * lines from it into job material (job_materials), each on one of the job's cost codes. Assemblies
 * expand into their parts (qty = member qty x assembly qty). The estimate is not a purchasing
 * gate: copying past it, or adding material that was not on it, is allowed. Purchase approval
 * is the gate. Estimated against purchased is a company report, not a check on this screen.
 *
 * Purchasing is a request: material lines on a real cost code (not the job's TBD default) go out as
 * a purchase request; the job's Project Manager approves (owners and admins when no PM is set;
 * nobody approves their own request, the owner included). Purchasing does not approve. It lists
 * and fulfills a request only after someone is recorded in approved_by — a status alone is not
 * an approval. A non-draft row with no recorded approval stays off Purchasing and is shown to
 * owners and admins as needs approval. Once approved, Purchasing quotes vendors, places the PO,
 * receives it (partial receipts allowed) and closes it. Who approves a new request is the shop's
 * purchase levels, defaulting to the PM rule.
 */

export type Actor = Approver;
export class MaterialError extends ApprovalError {}

export type EstimateMember = { partId: number | null; partNumber: string; description: string; unit: string; unitCost: number; qty: number };
export type EstimateLine = {
  id: number; lineNo: number; section: string; partNumber: string; description: string; qty: number; unit: string; unitCost: number;
  partId: number | null; isAssembly: boolean; members: EstimateMember[]; copiedQty: number;
};
export type MaterialStatus = "draft" | "requested" | "approved" | "ordered" | "received";
export type Material = {
  id: number; fieldJobId: number; partId: number | null; partNumber: string; description: string; unit: string; qty: number; unitCost: number;
  costCodeId: number; costCode: string; costCodeDescription: string; costCodeIsDefault: boolean; sourceLineId: number | null; sourceLineNo: number | null;
  sourceMemberPartId: number | null; note: string; status: MaterialStatus; requestId: number | null;
  /** Section of the estimate line it was copied from ("" when added off the estimate). */
  sourceSection: string;
  /** Catalog name when the line was picked from the shop catalog. "" for estimate copies and typed lines. */
  sourceCatalog: string;
};
export type RequestStatus = "requested" | "approved" | "rejected" | "quoting" | "ordered" | "partial" | "received" | "closed";

export function canPurchase(a: Pick<Actor, "role" | "isOwner" | "isDeveloper">): boolean {
  return isApprovalAdmin(a) || /purchas/i.test(a.role);
}

/** Purchasing may list or fulfill a request only when an approver was recorded. */
export const RECORDED_APPROVAL = "Purchasing fulfills only a request with a recorded approval.";

export function hasRecordedApproval(approvedBy: string | null | undefined): boolean {
  return Boolean(approvedBy && approvedBy.trim());
}

const NO_APPROVAL_SQL = "coalesce(btrim(approved_by), '') = ''";

/**
 * Selected catalogs already live on catalog_prefs (user_id, module_id), one row per person.
 * My settings writes the same list to module "material" (the Material editor) and "manufacture"
 * (assemblies). "__all__" or no row means every catalog in the shop. This is not a new preference.
 */
export const ALL_MATERIAL_CATALOGS = "__all__";

export type CatalogHit = {
  id: number;
  catalog: string;
  partNumber: string;
  description: string;
  unit: string;
  unitCost: number;
};

export type PartDraft = {
  partId: number | null;
  catalog: string;
  partNumber: string;
  description: string;
  unit: string;
  unitCost: string;
  qty: string;
  costCodeId: number | null;
  /** The picked catalog row is an assembly. Add expands it into member parts. */
  assembly?: boolean;
};

/** null = every catalog (no row, empty, or the All sentinel). Otherwise the person's material list. */
export function parseMaterialCatalogSelection(raw: unknown): string[] | null {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  if (list.some((item) => String(item).trim() === ALL_MATERIAL_CATALOGS)) return null;
  const names = [...new Set(list.map((item) => String(item).trim()).filter((name) => name && name !== ALL_MATERIAL_CATALOGS))];
  return names.length ? names : null;
}

/** The material-editor catalog list for this person. Missing table or row means every catalog. */
export async function materialCatalogSelection(q: Query, userId: string): Promise<string[] | null> {
  const reg = await q<{ t: string | null }>(`select to_regclass('catalog_prefs')::text as t`);
  if (!reg[0]?.t) return null;
  const rows = await q<{ catalogs: string }>(
    `select catalogs from catalog_prefs where user_id = $1 and module_id = 'material' limit 1`,
    [userId],
  );
  if (!rows.length) return null;
  return parseMaterialCatalogSelection(rows[0].catalogs);
}

export function catalogLike(raw: string): string {
  return `%${raw.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/**
 * Part number and description across the shop catalog (parts.user_id is the shop id).
 * catalogs null searches every catalog; [] matches nothing. Another shop's parts are not returned.
 */
export async function searchJobCatalog(q: Query, a: Actor, input: { query: string; catalogs: string[] | null; limit?: number }): Promise<CatalogHit[]> {
  const term = input.query.trim();
  if (term.length < 1) return [];
  if (input.catalogs && input.catalogs.length === 0) return [];
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 40);
  const rows = await q<{ id: number; part_number: string; description: string; unit: string; unit_cost: number; catalog: string }>(
    `select id, part_number, description,
            coalesce(nullif(btrim(uom), ''), nullif(btrim(unit), ''), 'ea') as unit,
            unit_cost,
            coalesce(nullif(btrim(part_type), ''), nullif(btrim(section), ''), 'Misc') as catalog
     from parts
     where user_id = $1
       and coalesce(active, true) = true
       and coalesce(is_assembly, false) = false
       and (part_number ilike $2 escape '\\' or description ilike $2 escape '\\')
       and (
         $3::text[] is null
         or coalesce(nullif(btrim(part_type), ''), nullif(btrim(section), ''), 'Misc') = any($3::text[])
         or exists (
           select 1 from unnest(crok_catalog_names(coalesce(catalogs, '[]'))) n(name)
           where n.name = any($3::text[])
         )
       )
       and (
         $3::text[] is not null
         or cardinality(crok_catalog_names(coalesce(catalogs, '[]'))) = 0
         or exists (
           select 1 from unnest(crok_catalog_names(coalesce(catalogs, '[]'))) n(name)
           join shop_catalogs s on s.shop_id = parts.user_id and s.name = n.name and s.retired_at is null
         )
       )
     order by part_number, description
     limit $4`,
    [a.shopId, catalogLike(term), input.catalogs, limit],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    catalog: r.catalog,
    partNumber: r.part_number,
    description: r.description,
    unit: r.unit || "ea",
    unitCost: Number(r.unit_cost) || 0,
  }));
}

/** Part #, description, unit and unit cost come from the catalog. Qty and cost code stay as typed. */
export function fillFromCatalogHit<T extends PartDraft>(draft: T, hit: CatalogHit): T {
  return {
    ...draft,
    partId: hit.id,
    catalog: hit.catalog,
    partNumber: hit.partNumber,
    description: hit.description,
    unit: hit.unit || "ea",
    unitCost: Number.isFinite(hit.unitCost) ? moneyInput(hit.unitCost) : draft.unitCost,
  };
}

/** A typed part number is not a catalog pick. Description, qty, unit, cost and cost code stay. */
export function manualPartDraft<T extends PartDraft>(draft: T, partNumber: string): T {
  return { ...draft, partNumber, partId: null, catalog: "", assembly: false };
}

/** What proposal Find part returns. The job add row fills from this, not a second search. */
export type CatalogPartPick = {
  id: number;
  partNumber: string;
  description: string;
  partType?: string;
  section?: string;
  uom?: string;
  unit?: string;
  unitCost: number;
  isAssembly?: boolean;
  estimateCost?: number;
};

/**
 * One catalog row fills the add row: part #, description, unit, and cost.
 * An assembly fills the same way a proposal line does (the assembly itself).
 * Qty and cost code stay. Add still expands an assembly into its parts.
 */
export function draftFromCatalogPart<T extends PartDraft>(draft: T, part: CatalogPartPick): T {
  const unit = (part.uom || part.unit || "ea").trim() || "ea";
  return {
    ...fillFromCatalogHit(draft, {
      id: part.id,
      catalog: (part.partType || part.section || "").trim(),
      partNumber: part.partNumber,
      description: part.description,
      unit,
      unitCost: part.estimateCost != null ? part.estimateCost : Number(part.unitCost) || 0,
    }),
    assembly: Boolean(part.isAssembly),
  };
}

/** Parts / Assemblies chip changed. The picked catalog row cannot stay. Qty and cost code stay. */
export function clearCatalogPick<T extends PartDraft>(draft: T): T {
  return { ...draft, partId: null, catalog: "", partNumber: "", description: "", unit: "ea", unitCost: "", assembly: false };
}

/** The cost code on the latest job-material line, if the job has one. */
export function lastUsedCostCodeId(rows: readonly { id: number; costCodeId: number }[]): number | null {
  let best: { id: number; costCodeId: number } | null = null;
  for (const row of rows) if (!best || row.id > best.id) best = row;
  return best ? best.costCodeId : null;
}

/** Estimate copies stay "Est line N". A catalog pick shows that catalog. Anything else is Manual. */
export function materialSourceLabel(m: { sourceLineNo: number | null; sourceCatalog?: string | null }): string {
  if (m.sourceLineNo != null && m.sourceLineNo > 0) return `Est line ${m.sourceLineNo}`;
  const catalog = (m.sourceCatalog ?? "").trim();
  return catalog || "Manual";
}

export const OWN_REQUEST_MESSAGE = "You cannot approve your own purchase request.";
export const LABOR_NOT_PURCHASABLE = "Labor lines are hours, not material, so they cannot go on a purchase request.";
/** Shown on a line that is already on a purchase request. */
export const ALREADY_REQUESTED_NOTE = "Already on a purchase request, so it can't be selected again.";

const MATERIAL_STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  requested: "Requested",
  approved: "Approved",
  rejected: "Rejected",
  ordered: "Ordered",
  received: "Received",
};

/** True when the line has already left draft onto a purchase request. */
export function materialOnRequest(line: { status: string; requestId?: number | null }): boolean {
  if (line.requestId != null && Number(line.requestId) > 0) return true;
  return line.status !== "draft";
}

/**
 * A line can be picked for a purchase request when it is not on one yet.
 * Approval is the gate. A proposal section name (Material, Equipment, Control panel,
 * or the legacy Labor label) does not block the checkbox.
 */
export function materialSelectable(line: { status: string; sourceSection?: string | null; requestId?: number | null }): boolean {
  return !materialOnRequest(line);
}

/** Full status, including the request number. Nothing is shortened. */
export function materialStatusText(line: { status: string; requestId?: number | null }): string {
  const label = MATERIAL_STATUS_LABEL[line.status] ?? line.status;
  const id = line.requestId == null ? 0 : Number(line.requestId);
  return id > 0 ? `${label} #${id}` : label;
}

export type PickMark = "none" | "some" | "all";

/** Header and group checkboxes: all, some, or none of these ids are picked. */
export function pickMark(ids: readonly number[], picked: ReadonlySet<number>): PickMark {
  if (!ids.length) return "none";
  let n = 0;
  for (const id of ids) if (picked.has(id)) n += 1;
  if (n === 0) return "none";
  if (n === ids.length) return "all";
  return "some";
}

/** Select or clear a set of line ids. Other picks stay. */
export function applyPick(picked: ReadonlySet<number>, ids: readonly number[], on: boolean): Set<number> {
  const next = new Set(picked);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** The job's PM approves a request; owners and admins can approve someone else's. Nobody approves their own. */
export function requestApprovalRule(a: Actor, requesterUserId: string, pmUserId: string | null) {
  const r = approvalRule(a, { userId: requesterUserId, supervisorUserId: pmUserId });
  if (!r.ok && requesterUserId === a.userId) return { ok: false, reason: OWN_REQUEST_MESSAGE };
  if (r.ok) return r;
  return { ok: false, reason: r.reason.replace("their supervisor", "the job's Project Manager").replace("No supervisor is set", "No Project Manager is set") };
}

export type CopyRow = { partId: number | null; partNumber: string; description: string; unit: string; unitCost: number; qty: number; sourceMemberPartId: number | null };

/** Nested assemblies expand at most this deep; deeper members stay as one line. */
export const MAX_ASSEMBLY_DEPTH = 8;

/** A member that may itself be an assembly with members of its own (the catalog tree). */
export type TreeMember = EstimateMember & { isAssembly?: boolean; members?: TreeMember[] };

/**
 * Flatten an assembly's members to the parts to buy: sub-assemblies expand recursively
 * (qty multiplies down the tree). A cycle (an assembly inside itself) or a branch past
 * MAX_ASSEMBLY_DEPTH stops there and keeps that member as one line.
 */
export function flattenMembers(members: readonly TreeMember[], multiplier = 1, path: readonly (number | null)[] = [], depth = 1): EstimateMember[] {
  const out: EstimateMember[] = [];
  for (const m of members) {
    const qty = round(Number(m.qty) * multiplier);
    const kids = m.members ?? [];
    const cycle = m.partId != null && path.includes(m.partId);
    if (m.isAssembly && kids.length && !cycle && depth < MAX_ASSEMBLY_DEPTH) {
      out.push(...flattenMembers(kids, qty, [...path, m.partId], depth + 1));
    } else {
      out.push({ partId: m.partId, partNumber: m.partNumber, description: m.description, unit: m.unit, unitCost: Number(m.unitCost) || 0, qty });
    }
  }
  return out;
}

/** What one estimate line becomes when copied: itself, or its assembly members (nested ones expanded) x the qty copied. */
export function expandLine(line: Pick<EstimateLine, "partId" | "partNumber" | "description" | "unit" | "unitCost" | "isAssembly"> & { members: readonly TreeMember[] }, qty: number): CopyRow[] {
  if (!(qty > 0)) throw new MaterialError("Quantity must be more than zero.");
  if (line.isAssembly && line.members.length) {
    return flattenMembers(line.members, 1, [line.partId]).map((m) => ({
      partId: m.partId, partNumber: m.partNumber, description: m.description || m.partNumber || "Part", unit: m.unit || "ea",
      unitCost: Number(m.unitCost) || 0, qty: round(Number(m.qty) * qty), sourceMemberPartId: m.partId,
    }));
  }
  return [{ partId: line.partId, partNumber: line.partNumber, description: line.description || line.partNumber || "Material", unit: line.unit || "ea", unitCost: Number(line.unitCost) || 0, qty: round(qty), sourceMemberPartId: null }];
}

/**
 * SQL: the leaf parts of assembly `asm` (an SQL expression), nested assemblies expanded with qty
 * multiplied, cycle-guarded and at most MAX_ASSEMBLY_DEPTH deep. Columns: id, part_number,
 * description, unit, unit_cost, qty, ord (sort key).
 */
export function flatMembersSql(asm: string): string {
  return `(with recursive t(component_id, qty, depth, path, ord, cyc) as (
      select m.component_id, m.qty::double precision, 1, array[m.assembly_id, m.component_id], array[m.id], m.component_id = m.assembly_id
        from assembly_members m where m.assembly_id = ${asm}
      union all
      select m.component_id, t.qty * m.qty::double precision, t.depth + 1, t.path || m.component_id, t.ord || m.id, m.component_id = any(t.path)
        from t join parts pc on pc.id = t.component_id and coalesce(pc.is_assembly, false)
        join assembly_members m on m.assembly_id = t.component_id
       where t.depth < ${MAX_ASSEMBLY_DEPTH} and not t.cyc
    )
    select c.id, c.part_number, c.description, coalesce(nullif(c.uom, ''), c.unit) as unit, c.unit_cost, t.qty, t.ord
      from t join parts c on c.id = t.component_id
     where not exists (
       select 1 from t k where array_length(k.ord, 1) = array_length(t.ord, 1) + 1 and k.ord[1:array_length(t.ord, 1)] = t.ord))`;
}

/** Labor lines may be copied (to track them on a cost code) but never purchased. */
export function laborCopyWarning(lineNo: number): string {
  return `Line ${lineNo} is Labor: it is tracked on the job but cannot go on a purchase request.`;
}

function round(n: number) {
  return Math.round(n * 10000) / 10000;
}

// ---------------------------------------------------------------- database

async function users(q: Query, a: Actor) {
  return shopUserIds(q, { userId: a.userId, shopId: a.shopId, canEdit: false });
}

export async function jobInShop(q: Query, a: Actor, fieldJobId: number): Promise<{ id: number; number: string; pmUserId: string | null; pmEmployeeId: number | null; pmName: string }> {
  const r = (await q<{ id: number; number: string; pm_employee_id: number | null; pm_user: string | null; pm_name: string | null }>(
    `select f.id, f.number, f.pm_employee_id, e.user_id as pm_user, e.name as pm_name
     from field_jobs f left join employees e on e.id = f.pm_employee_id and e.active
     where f.id = $1 and f.user_id = any($2::text[])`,
    [fieldJobId, await users(q, a)],
  ))[0];
  if (!r) throw new MaterialError("That job is not on this shop.");
  return { id: Number(r.id), number: r.number, pmUserId: r.pm_user, pmEmployeeId: r.pm_employee_id == null ? null : Number(r.pm_employee_id), pmName: r.pm_name || "" };
}

type CodeRow = { id: number; field_job_id: number; code: string; active: boolean; is_default: boolean };
async function codeOf(q: Query, costCodeId: number): Promise<CodeRow | undefined> {
  return (await q<CodeRow>(
    `select id, field_job_id, code, active, coalesce((to_jsonb(c) ->> 'is_default')::boolean, false) as is_default from job_cost_codes c where id = $1`,
    [costCodeId],
  ))[0];
}

/** The purchasing guard: a job on this shop, and one of its active cost codes that is not TBD. */
export async function assertPurchasable(q: Query, a: Actor, fieldJobId: number | null | undefined, costCodeId: number | null | undefined, kind: "material" | "receipt" = "material"): Promise<void> {
  if (!fieldJobId) throw new MaterialError("Material needs a job number before it can be purchased.");
  await jobInShop(q, a, fieldJobId);
  if (!costCodeId) throw new MaterialError(kind === "receipt" ? "Pick a cost code for this receipt before you submit it." : "Pick a cost code before requesting this material.");
  const c = await codeOf(q, costCodeId);
  if (!c || Number(c.field_job_id) !== fieldJobId) throw new MaterialError("That cost code is not on this job.");
  if (c.is_default) throw new MaterialError(kind === "receipt" ? RECEIPT_TBD_MESSAGE : "Pick a real cost code (not TBD) before requesting this material.");
  if (!c.active) throw new MaterialError(`Cost code ${c.code} is archived.`);
}

async function assertJobCode(q: Query, fieldJobId: number, costCodeId: number): Promise<CodeRow> {
  const c = await codeOf(q, costCodeId);
  if (!c || Number(c.field_job_id) !== fieldJobId) throw new MaterialError("That cost code is not on this job.");
  if (!c.active) throw new MaterialError(`Cost code ${c.code} is archived.`);
  return c;
}

export async function listEstimateLines(q: Query, a: Actor, fieldJobId: number): Promise<EstimateLine[]> {
  await jobInShop(q, a, fieldJobId);
  const rows = await q<{
    id: number; line_no: number; section: string; part_number: string; description: string; qty: number; unit: string; unit_cost: number;
    part_id: number | null; is_assembly: boolean; members: EstimateMember[] | string; copied: number;
  }>(
    `select l.id, l.line_no, l.section, l.part_number, l.description, l.qty, l.unit, l.unit_cost, l.part_id, l.is_assembly, l.members,
            coalesce((select sum(m.qty) from job_materials m where m.source_line_id = l.id and m.source_member_part_id is null), 0) as copied
     from job_estimate_lines l where l.field_job_id = $1 order by l.line_no`,
    [fieldJobId],
  );
  return rows.map((r) => ({
    id: Number(r.id), lineNo: Number(r.line_no), section: r.section, partNumber: r.part_number, description: r.description,
    qty: Number(r.qty), unit: r.unit, unitCost: Number(r.unit_cost), partId: r.part_id == null ? null : Number(r.part_id),
    isAssembly: Boolean(r.is_assembly),
    members: ((typeof r.members === "string" ? JSON.parse(r.members) : r.members) as EstimateMember[]) ?? [],
    copiedQty: Number(r.copied),
  }));
}

/** How much of an assembly line has been copied: the qty of its first member divided by that member's qty. */
async function assemblyCopied(q: Query, line: EstimateLine): Promise<number> {
  const first = line.members[0];
  if (!first || !(Number(first.qty) > 0)) return 0;
  const r = (await q<{ s: number }>(
    `select coalesce(sum(qty), 0) as s from job_materials where source_line_id = $1 and source_member_part_id is not distinct from $2`,
    [line.id, first.partId],
  ))[0];
  return round(Number(r?.s ?? 0) / Number(first.qty));
}

export async function estimateLinesWithCopies(q: Query, a: Actor, fieldJobId: number): Promise<EstimateLine[]> {
  const lines = await listEstimateLines(q, a, fieldJobId);
  for (const l of lines) if (l.isAssembly && l.members.length) l.copiedQty = await assemblyCopied(q, l);
  return lines;
}

const MAT_SELECT = `m.id, m.field_job_id, m.part_id, m.part_number, m.description, m.unit, m.qty, m.unit_cost, m.cost_code_id,
  c.code as cost_code, coalesce(c.description, '') as cost_code_description,
  coalesce((to_jsonb(c) ->> 'is_default')::boolean, false) as code_default, m.source_line_id, l.line_no,
  m.source_member_part_id, m.note, m.status, m.request_id, coalesce(l.section, '') as source_section,
  coalesce(m.source_catalog, '') as source_catalog`;
type MatRow = {
  id: number; field_job_id: number; part_id: number | null; part_number: string; description: string; unit: string; qty: number; unit_cost: number;
  cost_code_id: number; cost_code: string; cost_code_description?: string | null; code_default: boolean; source_line_id: number | null; line_no: number | null;
  source_member_part_id: number | null; note: string; status: MaterialStatus; request_id: number | null; source_section?: string | null;
  source_catalog?: string | null;
};
const toMat = (r: MatRow): Material => ({
  id: Number(r.id), fieldJobId: Number(r.field_job_id), partId: r.part_id == null ? null : Number(r.part_id), partNumber: r.part_number,
  description: r.description, unit: r.unit, qty: Number(r.qty), unitCost: Number(r.unit_cost), costCodeId: Number(r.cost_code_id),
  costCode: r.cost_code, costCodeDescription: (r.cost_code_description ?? "").trim(), costCodeIsDefault: Boolean(r.code_default),
  sourceLineId: r.source_line_id == null ? null : Number(r.source_line_id),
  sourceLineNo: r.line_no == null ? null : Number(r.line_no), sourceMemberPartId: r.source_member_part_id == null ? null : Number(r.source_member_part_id),
  note: r.note, status: r.status, requestId: r.request_id == null ? null : Number(r.request_id),
  sourceSection: r.source_section ?? "",
  sourceCatalog: r.source_catalog ?? "",
});

export async function listMaterials(q: Query, a: Actor, fieldJobId: number): Promise<Material[]> {
  await jobInShop(q, a, fieldJobId);
  const rows = await q<MatRow>(
    `select ${MAT_SELECT} from job_materials m join job_cost_codes c on c.id = m.cost_code_id
     left join job_estimate_lines l on l.id = m.source_line_id
     where m.field_job_id = $1 order by m.id`,
    [fieldJobId],
  );
  return rows.map(toMat);
}

async function insertRow(q: Query, a: Actor, fieldJobId: number, row: CopyRow, code: CodeRow, sourceLineId: number | null, note = "", sourceCatalog = ""): Promise<number> {
  const r = await q<{ id: number }>(
    `insert into job_materials (field_job_id, part_id, part_number, description, unit, qty, unit_cost, cost_code_id, cost_code,
                                source_line_id, source_member_part_id, note, created_by, source_catalog)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
    [fieldJobId, row.partId, row.partNumber.slice(0, 80), row.description.slice(0, 300), row.unit.slice(0, 20), row.qty, row.unitCost,
     code.id, code.code, sourceLineId, row.sourceMemberPartId, note.slice(0, 300), a.userId, sourceCatalog.slice(0, 80)],
  );
  return Number(r[0].id);
}

export type CopyPick = { lineId: number; qty?: number; costCodeId: number };

/** Copy estimate lines into job material. Assemblies expand into their parts, all on the picked code.
 *  A move that does not name a qty skips a line already on the job, so Move all / Move selected cannot duplicate it.
 *  An explicit qty still copies that amount. The estimate quantity is not a limit. */
export async function copyFromEstimate(q: Query, a: Actor, fieldJobId: number, picks: CopyPick[]): Promise<{ ids: number[]; warnings: string[]; skipped: number[] }> {
  if (!picks.length) throw new MaterialError("Pick at least one estimate line.");
  const lines = new Map((await estimateLinesWithCopies(q, a, fieldJobId)).map((l) => [l.id, l]));
  const ids: number[] = [];
  const warnings: string[] = [];
  const skipped: number[] = [];
  for (const p of picks) {
    const line = lines.get(p.lineId);
    if (!line) throw new MaterialError("That estimate line is not on this job.");
    const code = await assertJobCode(q, fieldJobId, p.costCodeId);
    if (p.qty == null && line.copiedQty > 0) {
      skipped.push(line.lineNo);
      continue;
    }
    const qty = p.qty ?? (Math.max(round(line.qty - line.copiedQty), 0) || line.qty || 1);
    if (isLaborSection(line.section)) warnings.push(laborCopyWarning(line.lineNo));
    for (const row of expandLine(line, qty)) {
      if (!(Number(row.unitCost) > 0)) {
        const note = await zeroCostCopyWarning(q, a.shopId, row);
        if (note && !warnings.includes(note)) warnings.push(note);
      }
      ids.push(await insertRow(q, a, fieldJobId, row, code, line.id));
    }
    line.copiedQty = round(line.copiedQty + qty);
  }
  return { ids, warnings, skipped };
}

export type CatalogAdd = { partId?: number | null; partNumber?: string; description: string; unit?: string; unitCost?: number; qty: number; costCodeId: number; note?: string };

/** Add material from the catalog or typed in. It does not have to be on the estimate.
 *  catalogs null (or omitted) is every catalog in the shop. A list limits a picked part to those catalogs. */
export async function addOffEstimate(q: Query, a: Actor, fieldJobId: number, input: CatalogAdd, scope?: { catalogs: string[] | null }): Promise<{ ids: number[]; warnings: string[] }> {
  await jobInShop(q, a, fieldJobId);
  const code = await assertJobCode(q, fieldJobId, input.costCodeId);
  let row: CopyRow = {
    partId: input.partId ?? null, partNumber: (input.partNumber ?? "").trim(), description: input.description.trim(), unit: (input.unit || "ea").trim(),
    unitCost: Number(input.unitCost) || 0, qty: Number(input.qty), sourceMemberPartId: null,
  };
  if (!row.description) throw new MaterialError("Describe the material.");
  if (!(row.qty > 0)) throw new MaterialError("Quantity must be more than zero.");
  const ids: number[] = [];
  let sourceCatalog = "";
  if (row.partId) {
    const part = (await q<{ id: number; part_number: string; description: string; unit: string; unit_cost: number; is_assembly: boolean; catalog: string }>(
      `select id, part_number, description, coalesce(nullif(btrim(uom), ''), nullif(btrim(unit), ''), 'ea') as unit, unit_cost,
              coalesce(is_assembly, false) as is_assembly,
              coalesce(nullif(btrim(part_type), ''), nullif(btrim(section), ''), 'Misc') as catalog
       from parts where id = $1 and user_id = $2`,
      [row.partId, a.shopId],
    ))[0];
    if (!part) throw new MaterialError("That catalog item is not on this shop.");
    if (scope?.catalogs && !scope.catalogs.includes(part.catalog)) throw new MaterialError("That part is not in your selected catalogs.");
    sourceCatalog = part.catalog;
    if (part.is_assembly) {
      // Nested assemblies expand to their parts (cycle-guarded, depth-limited).
      const members = await q<{ id: number; part_number: string; description: string; unit: string; unit_cost: number; qty: number }>(
        `select f.id, f.part_number, f.description, f.unit, f.unit_cost, f.qty from ${flatMembersSql("$1")} f order by f.ord`,
        [part.id],
      );
      const rows = expandLine({ partId: part.id, partNumber: part.part_number, description: part.description, unit: part.unit, unitCost: part.unit_cost, isAssembly: true,
        members: members.map((m) => ({ partId: Number(m.id), partNumber: m.part_number, description: m.description, unit: m.unit, unitCost: Number(m.unit_cost), qty: Number(m.qty) })) }, row.qty);
      for (const r of rows) ids.push(await insertRow(q, a, fieldJobId, r, code, null, input.note, sourceCatalog));
      return { ids, warnings: [] };
    }
    row = { ...row, partNumber: part.part_number, description: row.description || part.description, unit: input.unit || part.unit, unitCost: input.unitCost ?? Number(part.unit_cost) };
  }
  ids.push(await insertRow(q, a, fieldJobId, row, code, null, input.note, sourceCatalog));
  return { ids, warnings: [] };
}

async function materialFor(q: Query, a: Actor, id: number): Promise<Material> {
  const r = (await q<MatRow & { user_id: string }>(
    `select ${MAT_SELECT}, f.user_id from job_materials m join job_cost_codes c on c.id = m.cost_code_id
     join field_jobs f on f.id = m.field_job_id left join job_estimate_lines l on l.id = m.source_line_id
     where m.id = $1 and f.user_id = any($2::text[])`,
    [id, await users(q, a)],
  ))[0];
  if (!r) throw new MaterialError("That material line is not on this shop.");
  return toMat(r);
}

/** Change qty, cost code or note on a draft line. Requested lines are locked until rejected. */
export async function updateMaterial(q: Query, a: Actor, id: number, patch: { qty?: number; costCodeId?: number; note?: string }): Promise<Material> {
  const m = await materialFor(q, a, id);
  if (m.status !== "draft") throw new MaterialError("That line is on a purchase request and is locked.");
  const qty = patch.qty ?? m.qty;
  if (!(qty > 0)) throw new MaterialError("Quantity must be more than zero.");
  const code = patch.costCodeId ? await assertJobCode(q, m.fieldJobId, patch.costCodeId) : null;
  await q(
    `update job_materials set qty = $2, cost_code_id = coalesce($3, cost_code_id), cost_code = coalesce($4, cost_code), note = $5, updated_at = now()
     where id = $1 and status = 'draft'`,
    [id, round(qty), code?.id ?? null, code?.code ?? null, (patch.note ?? m.note).slice(0, 300)],
  );
  return materialFor(q, a, id);
}

export async function removeMaterial(q: Query, a: Actor, id: number): Promise<Material> {
  const m = await materialFor(q, a, id);
  if (m.status !== "draft") throw new MaterialError("That line is on a purchase request and cannot be removed.");
  await q(`delete from job_materials where id = $1 and status = 'draft'`, [id]);
  return m;
}

// ---------------------------------------------------------------- purchase requests

/** A job-material id from the screen. Postgres and the request payload do not always use the same JS type. */
function requestMaterialId(value: unknown): number | null {
  if (typeof value === "bigint" || typeof value === "number") {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  if (typeof value === "string" && /^[1-9]\d*$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

export async function createRequest(q: Query, a: Actor, fieldJobId: number, materialIds: readonly unknown[], note = ""): Promise<number> {
  const job = await jobInShop(q, a, fieldJobId);
  if (!materialIds.length) throw new MaterialError("Pick the material lines to request.");
  // includes() is strict, so a string id never matches the number Number(row.id) stored on the line.
  // Estimate copies and catalog adds are the same job_materials rows; compare them as integers.
  const wanted: number[] = [];
  const seen = new Set<number>();
  for (const value of materialIds) {
    const n = requestMaterialId(value);
    if (n == null) throw new MaterialError("Some of those lines are not on this job.");
    if (!seen.has(n)) {
      seen.add(n);
      wanted.push(n);
    }
  }
  const found = new Map<number, Material>();
  for (const m of await listMaterials(q, a, job.id)) {
    const id = Number(m.id);
    if (seen.has(id)) found.set(id, m);
  }
  if (found.size !== seen.size) throw new MaterialError("Some of those lines are not on this job.");
  const mats = wanted.map((id) => found.get(id)!);
  for (const m of mats) {
    if (!materialSelectable(m)) throw new MaterialError(`${m.description} is already on a request.`);
    await assertPurchasable(q, a, job.id, m.costCodeId);
  }
  const r = await q<{ id: number }>(
    `insert into purchase_requests (field_job_id, status, note, requested_by, shop_id) values ($1, 'requested', $2, $3, $4) returning id`,
    [job.id, note.slice(0, 500), a.userId, a.shopId],
  );
  const id = Number(r[0].id);
  await q(`update job_materials set status = 'requested', request_id = $1, updated_at = now() where id = any($2::int[]) and status = 'draft'`, [id, wanted]);
  return id;
}

type ReqRow = {
  id: number; field_job_id: number; status: RequestStatus; note: string; requested_by: string; requested_at: string; job_number: string; job_name: string;
  pm_user: string | null; pm_name: string | null; approved_by: string | null; approved_at: string | null; rejected_by: string | null; rejected_at: string | null;
  reject_reason: string; ordered_by: string | null; ordered_at: string | null; order_ref: string; vendor: string; received_by: string | null; received_at: string | null;
};
export type PurchaseRequest = {
  id: number; fieldJobId: number; jobNumber: string; jobName: string; status: RequestStatus; note: string; requestedBy: string; requestedAt: string;
  pm: string; rejectReason: string; vendor: string; orderRef: string; decidedAt: string; lines: Material[]; total: number;
  supplyLabel: string;
  canApprove: boolean; canOrder: boolean; canReceive: boolean; why: string;
  /** Status is past draft, but approved_by was never recorded. Hidden from Purchasing. */
  needsApproval: boolean;
};

async function loadRequest(q: Query, a: Actor, id: number): Promise<ReqRow> {
  const r = (await q<ReqRow>(
    `select r.*, r.requested_at::text as requested_at, r.approved_at::text as approved_at, r.rejected_at::text as rejected_at,
            r.ordered_at::text as ordered_at, r.received_at::text as received_at,
            coalesce(f.number, case when r.field_job_id is null then 'Stock' else '' end) as job_number,
            coalesce(f.name, case when r.field_job_id is null then 'Stock work order' else '' end) as job_name,
            e.user_id as pm_user, e.name as pm_name
     from purchase_requests r
     left join field_jobs f on f.id = r.field_job_id
     left join employees e on e.id = f.pm_employee_id and e.active
     where r.id = $1 and (
       (r.field_job_id is not null and f.user_id = any($2::text[]))
       or (r.field_job_id is null and r.shop_id = $3)
     )`,
    [id, await users(q, a), a.shopId],
  ))[0];
  if (!r) throw new MaterialError("That purchase request is not on this shop.");
  return r;
}

async function moveRequest(q: Query, id: number, from: RequestStatus, sets: string, params: unknown[], matStatus: MaterialStatus | null): Promise<void> {
  const n = await q<{ id: number }>(
    `update purchase_requests set status = ${sets} where id = $${params.length + 1} and status = $${params.length + 2} returning id`,
    [...params, id, from],
  );
  if (!n.length) throw new MaterialError("That request changed; refresh and try again.");
  if (matStatus === "draft") await q(`update job_materials set status = 'draft', request_id = null, updated_at = now() where request_id = $1`, [id]);
  else if (matStatus) await q(`update job_materials set status = $2, updated_at = now() where request_id = $1`, [id, matStatus]);
}

export type RequestStep = { id: number; jobNumber: string; requester: string };

async function requestLines(q: Query, id: number): Promise<Material[]> {
  return (await q<MatRow>(
    `select ${MAT_SELECT} from job_materials m join job_cost_codes c on c.id = m.cost_code_id left join job_estimate_lines l on l.id = m.source_line_id
     where m.request_id = $1 order by m.id`,
    [id],
  )).map(toMat);
}

/** Lines saved on a rejected request (migration 0071); [] when missing or unreadable. */
export function savedLines(raw: unknown): Material[] {
  let v = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return []; }
  }
  return Array.isArray(v) ? (v as Material[]) : [];
}

async function purchaseRule(q: Query, a: Actor, requester: string, pmUserId: string | null, total: number) {
  const levels = await loadApprovalLevels(q, a.shopId);
  if (isLegacyPurchase(levels.purchases)) return requestApprovalRule(a, requester, pmUserId);
  return customLevelRule(levels.purchases, total, a, { userId: requester, pmUserId, supervisorUserId: null }, "purchase");
}

export async function approveRequest(q: Query, a: Actor, id: number): Promise<RequestStep> {
  const r = await loadRequest(q, a, id);
  // A row that skipped the queue (ordered, quoting, …) keeps its status. Recording the
  // approver is what lets Purchasing see it. Only an owner or admin can do that.
  if (!hasRecordedApproval(r.approved_by) && r.status !== "requested" && r.status !== "rejected") {
    if (!isApprovalAdmin(a)) throw new MaterialError("Only an owner or admin can record this approval.");
    if (r.requested_by === a.userId) throw new MaterialError(OWN_REQUEST_MESSAGE);
    const n = await q<{ id: number }>(
      `update purchase_requests set approved_by = $1, approved_at = now()
       where id = $2 and ${NO_APPROVAL_SQL} returning id`,
      [a.userId, id],
    );
    if (!n.length) throw new MaterialError("That request changed; refresh and try again.");
    return { id, jobNumber: r.job_number, requester: r.requested_by };
  }
  if (r.status !== "requested") throw new MaterialError(`That request is already ${r.status}.`);
  const lines = await requestLines(q, id);
  const total = Math.round(lines.reduce((s, m) => s + m.qty * m.unitCost, 0) * 100) / 100;
  const rule = await purchaseRule(q, a, r.requested_by, r.pm_user, total);
  if (!rule.ok) throw new MaterialError(rule.reason);
  await moveRequest(q, id, "requested", `'approved', approved_by = $1, approved_at = now()`, [a.userId], "approved");
  return { id, jobNumber: r.job_number, requester: r.requested_by };
}

export async function rejectRequest(q: Query, a: Actor, id: number, reason: unknown): Promise<RequestStep & { reason: string }> {
  const why = cleanReason(reason, "a reason for the rejection");
  const r = await loadRequest(q, a, id);
  if (r.status !== "requested") throw new MaterialError(`That request is already ${r.status}.`);
  const pending = await requestLines(q, id);
  const total = Math.round(pending.reduce((s, m) => s + m.qty * m.unitCost, 0) * 100) / 100;
  const rule = await purchaseRule(q, a, r.requested_by, r.pm_user, total);
  if (!rule.ok) throw new MaterialError(rule.reason);
  // The lines go back to draft (and lose their request link), so keep a copy for the history.
  const lines = await requestLines(q, id);
  await moveRequest(q, id, "requested", `'rejected', rejected_by = $1, rejected_at = now(), reject_reason = $2`, [a.userId, why], "draft");
  await q(`update purchase_requests set rejected_lines = $2::jsonb where id = $1`, [id, JSON.stringify(lines)]).catch(() => undefined);
  const { releaseShortageLinks } = await import("./manufacturing/supply.ts");
  await releaseShortageLinks(q, a.shopId, id);
  return { id, jobNumber: r.job_number, requester: r.requested_by, reason: why };
}

export async function markOrdered(q: Query, a: Actor, id: number, input: { vendor?: string; orderRef?: string }): Promise<RequestStep> {
  if (!canPurchase(a)) throw new MaterialError("Only Purchasing, an owner or an admin can mark a request ordered.");
  const r = await loadRequest(q, a, id);
  if (r.status !== "approved") throw new MaterialError("Only an approved request can be ordered.");
  if (!hasRecordedApproval(r.approved_by)) throw new MaterialError(RECORDED_APPROVAL);
  await moveRequest(q, id, "approved", `'ordered', ordered_by = $1, ordered_at = now(), vendor = $2, order_ref = $3`,
    [a.userId, (input.vendor ?? "").trim().slice(0, 200), (input.orderRef ?? "").trim().slice(0, 80)], "ordered");
  return { id, jobNumber: r.job_number, requester: r.requested_by };
}

export async function markReceived(q: Query, a: Actor, id: number): Promise<RequestStep> {
  if (!canPurchase(a)) throw new MaterialError("Only Purchasing, an owner or an admin can mark a request received.");
  const r = await loadRequest(q, a, id);
  if (!hasRecordedApproval(r.approved_by)) throw new MaterialError(RECORDED_APPROVAL);
  if (r.status !== "ordered") throw new MaterialError("Only an ordered request can be received.");
  await moveRequest(q, id, "ordered", `'received', received_by = $1, received_at = now()`, [a.userId], "received");
  return { id, jobNumber: r.job_number, requester: r.requested_by };
}

/**
 * Requests for /approvals (Purchases tab). "approve": requested ones this person may approve,
 * plus non-draft rows with no recorded approver (owners and admins, labeled needs approval).
 * "purchasing": rows Purchasing may fulfill — a recorded approval, not just a status.
 * "history": everything recent. A job id narrows to one job (the Jobs screen).
 */
export async function listRequests(q: Query, a: Actor, view: "approve" | "purchasing" | "history", fieldJobId?: number): Promise<PurchaseRequest[]> {
  const us = await users(q, a);
  const open = ["approved", "quoting", "ordered", "partial", "received"];
  const status = view === "approve" ? ["requested", ...open, "closed"] : view === "purchasing" ? open : ["requested", "approved", "rejected", "quoting", "ordered", "partial", "received", "closed"];
  const gate = view === "purchasing"
    ? " and coalesce(btrim(r.approved_by), '') <> ''"
    : view === "approve"
      ? " and (r.status = 'requested' or coalesce(btrim(r.approved_by), '') = '')"
      : "";
  const rows = await q<ReqRow>(
    `select r.*, r.requested_at::text as requested_at, r.approved_at::text as approved_at, r.rejected_at::text as rejected_at,
            r.ordered_at::text as ordered_at, r.received_at::text as received_at,
            coalesce(f.number, case when r.field_job_id is null then 'Stock' else '' end) as job_number,
            coalesce(f.name, case when r.field_job_id is null then 'Stock work order' else '' end) as job_name,
            e.user_id as pm_user, e.name as pm_name
     from purchase_requests r
     left join field_jobs f on f.id = r.field_job_id
     left join employees e on e.id = f.pm_employee_id and e.active
     where (
       (r.field_job_id is not null and f.user_id = any($1::text[]))
       or (r.field_job_id is null and r.shop_id = $4)
     ) and r.status = any($2::text[]) and ($3::int is null or r.field_job_id = $3)${gate}
     order by r.id ${view === "history" ? "desc" : "asc"} limit 200`,
    [us, status, fieldJobId ?? null, a.shopId],
  );
  const names = new Map(
    (await q<{ user_id: string; name: string }>(`select user_id, name from employees where shop_id = $1 and user_id is not null`, [a.shopId])).map((e) => [e.user_id, e.name]),
  );
  const buyer = canPurchase(a);
  const purchaseLevels = await loadApprovalLevels(q, a.shopId);
  const supplyLabels = await import("./manufacturing/supply.ts")
    .then((mod) => mod.linkedWorkOrders(q, a.shopId, rows.map((row) => Number(row.id))))
    .catch(() => new Map<number, { id: number; number: string; title: string; jobLabel: string }[]>());
  const out: PurchaseRequest[] = [];
  for (const r of rows) {
    let lines = await requestLines(q, Number(r.id));
    if (!lines.length && r.status === "rejected") lines = savedLines((r as ReqRow & { rejected_lines?: unknown }).rejected_lines);
    const total = requestTotal(lines.map((m) => ({ qty: m.qty, unitCost: m.unitCost })));
    const recorded = hasRecordedApproval(r.approved_by);
    const needsApproval = !recorded && r.status !== "requested" && r.status !== "rejected";
    const rule = isLegacyPurchase(purchaseLevels.purchases)
      ? requestApprovalRule(a, r.requested_by, r.pm_user)
      : customLevelRule(purchaseLevels.purchases, total, a, { userId: r.requested_by, pmUserId: r.pm_user, supervisorUserId: null }, "purchase");
    const adminFix = needsApproval && isApprovalAdmin(a) && r.requested_by !== a.userId;
    out.push({
      id: Number(r.id), fieldJobId: Number(r.field_job_id) || 0, jobNumber: r.job_number || "", jobName: r.job_name || "", status: r.status, note: r.note,
      requestedBy: names.get(r.requested_by) || (r.requested_by === a.shopId ? "Owner" : r.requested_by), requestedAt: r.requested_at,
      pm: r.pm_name || "", rejectReason: r.reject_reason, vendor: r.vendor, orderRef: r.order_ref,
      decidedAt: r.received_at || r.ordered_at || r.rejected_at || r.approved_at || "",
      lines, total,
      supplyLabel: (supplyLabels.get(Number(r.id)) ?? []).map((row) => `Work order ${row.number || row.title} · ${row.jobLabel}`).join("; "),
      canApprove: (r.status === "requested" && rule.ok) || adminFix,
      canOrder: r.status === "approved" && buyer && recorded,
      canReceive: r.status === "ordered" && buyer && recorded,
      why: needsApproval ? "needs approval" : rule.reason,
      needsApproval,
    });
  }
  return view === "approve" ? out.filter((r) => r.canApprove) : out;
}

/** Set (or clear) the job's Project Manager. Owners and admins only; the PM must be able to sign in. */
export async function setJobPm(q: Query, a: Actor, fieldJobId: number, employeeId: number | null): Promise<{ number: string; name: string }> {
  if (!isApprovalAdmin(a)) throw new MaterialError("Only an owner or admin can set the Project Manager.");
  const job = await jobInShop(q, a, fieldJobId);
  let name = "";
  if (employeeId) {
    const e = (await q<{ name: string; user_id: string | null; active: boolean }>(
      `select name, user_id, active from employees where id = $1 and shop_id = $2`,
      [employeeId, a.shopId],
    ))[0];
    if (!e) throw new MaterialError("That person is not on this shop.");
    if (!e.user_id || !e.active) throw new MaterialError(`${e.name} cannot sign in, so they cannot approve purchases.`);
    name = e.name;
  }
  await q(`update field_jobs set pm_employee_id = $1 where id = $2`, [employeeId, job.id]);
  return { number: job.number, name };
}

// ---------------------------------------------------------------- receipts

/** The field job for an estimate/job record (projects): by id link, then by number. */
export async function fieldJobForProject(q: Query, a: Actor, projectId: number): Promise<number | null> {
  const r = (await q<{ id: number }>(
    `select f.id from field_jobs f join projects p on p.id = $1
     where f.user_id = any($2::text[]) and (f.source_project_id = p.id or f.source_ref = p.number or f.number = p.number)
     order by (f.source_project_id = p.id) desc nulls last, f.id desc limit 1`,
    [projectId, await users(q, a)],
  ))[0];
  return r ? Number(r.id) : null;
}

/**
 * A receipt must sit on a real cost code of its job (not TBD), and may point at one of the job's
 * material lines. Returns the code text to store.
 */
export async function assertReceiptCoding(q: Query, a: Actor, projectId: number, costCodeId: number | null | undefined, materialId?: number | null): Promise<{ fieldJobId: number; code: string }> {
  const fieldJobId = await fieldJobForProject(q, a, projectId);
  if (!fieldJobId) throw new MaterialError("Open this job on the Jobs screen and add a cost code before accepting receipts for it.");
  await assertPurchasable(q, a, fieldJobId, costCodeId, "receipt");
  const code = (await codeOf(q, costCodeId!))!;
  if (materialId) {
    const m = await materialFor(q, a, materialId);
    if (m.fieldJobId !== fieldJobId) throw new MaterialError("That material line is on another job.");
    if (!receiptPickable(m.status)) throw new MaterialError(`That material line is ${m.status}; pick a line still waiting on a receipt.`);
  }
  return { fieldJobId, code: code.code };
}

// ---------------------------------------------------------------- new jobs

/**
 * Fill a newly opened job's read-only estimate copy from field_jobs.snapshot (same rule as the 0046
 * backfill) and link it to its estimate record. Safe to call twice: does nothing once lines exist.
 */
export async function seedEstimateLines(q: Query, fieldJobId: number, sourceProjectId: number | null, shopUsers?: readonly string[]): Promise<number> {
  if (sourceProjectId) await q(`update field_jobs set source_project_id = $2 where id = $1 and source_project_id is null`, [fieldJobId, sourceProjectId]);
  const had = await q(`select 1 from job_estimate_lines where field_job_id = $1 limit 1`, [fieldJobId]);
  if (had.length) return 0;
  const rows = await q<{ id: number }>(
    `with j as (select id, user_id, source_project_id, source_rev, coalesce($2::text[], array[user_id]) as users,
                       case when snapshot ~ '^\\s*\\{' then snapshot::jsonb else '{}'::jsonb end as snap
                from field_jobs where id = $1)
     insert into job_estimate_lines (field_job_id, line_no, section, part_number, description, qty, unit, unit_cost,
                                     part_id, is_assembly, members, source_project_id, source_rev)
     select j.id, it.n::int,
            coalesce(nullif(btrim(it.v ->> 'estimateSectionName'), ''), nullif(btrim(it.v ->> 'section'), ''), 'Material'),
            coalesce(it.v ->> 'partNumber', ''), coalesce(it.v ->> 'description', ''),
            coalesce((it.v ->> 'qty')::double precision, 0), coalesce(it.v ->> 'unit', 'ea'), coalesce((it.v ->> 'unitCost')::double precision, 0),
            p.id, coalesce(p.is_assembly, false),
            coalesce((select jsonb_agg(jsonb_build_object('partId', f.id, 'partNumber', f.part_number, 'description', f.description,
                                                         'unit', f.unit, 'unitCost', f.unit_cost, 'qty', f.qty) order by f.ord)
                        from ${flatMembersSql("p.id")} f where p.is_assembly), '[]'::jsonb),
            j.source_project_id, j.source_rev
     from j cross join lateral jsonb_array_elements(case when jsonb_typeof(j.snap -> 'items') = 'array' then j.snap -> 'items' else '[]'::jsonb end)
          with ordinality as it(v, n)
     -- The shop's catalog (any of its user ids), one part per line: the job owner's copy first.
     left join lateral (
       select x.id, x.is_assembly from parts x
        where x.user_id = any(j.users) and x.part_number <> '' and x.part_number = it.v ->> 'partNumber'
        order by (x.user_id = j.user_id) desc, x.id limit 1
     ) p on true
     returning id`,
    [fieldJobId, shopUsers && shopUsers.length ? [...shopUsers] : null],
  );
  return rows.length;
}
