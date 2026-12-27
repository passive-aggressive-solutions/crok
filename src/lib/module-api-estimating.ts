/**
 * Read-only Estimating API. Totals come from computeTotals, the same function the screen uses.
 * A client total is not accepted. The customer name is the estimate's own text.
 */
import { loadEstimateCostState } from "./cost-blocks-db.ts";
import { managementMethodOf } from "./management-core.ts";
import {
  bearerFromRequest,
  credentialFromBearer,
  moduleEnabled,
  recordApiAudit,
  type ApiCredential,
} from "./module-api-core.ts";
import { readShopHourPricing } from "./hour-rates.ts";
import { resolveModuleScope, visibleShopIds } from "./module-scope-core.ts";
import { parseBusinessTabs, type ChangeStatus } from "./sections.ts";
import { cachedTableExists } from "./schema-probe.ts";
import { computeTotals } from "./totals.ts";
import type { ChangeOrder, LineItem } from "./types.ts";
import type { Q } from "./auth/mfa-methods-core.ts";

const JSON_HEADERS = { "cache-control": "no-store" };

export function apiJson(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: JSON_HEADERS });
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function bool(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

type Match =
  | { kind: "estimates" }
  | { kind: "estimate"; id: number }
  | { kind: "revisions"; id: number }
  | { kind: "revision"; id: number; rev: number }
  | { kind: "sections"; id: number }
  | { kind: "section"; id: number; sectionId: number }
  | { kind: "lines"; id: number }
  | { kind: "line"; id: number; lineId: number }
  | { kind: "totals"; id: number };

function positiveInt(raw: string | undefined): number | null {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function wholeInt(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

export function matchEstimatingPath(splat: string): Match | null {
  const parts = splat.split("/").filter(Boolean);
  if (parts.length === 1 && parts[0] === "estimates") return { kind: "estimates" };
  const id = positiveInt(parts[1]);
  if (parts[0] !== "estimates" || id == null) return null;
  if (parts.length === 2) return { kind: "estimate", id };
  if (parts.length === 3 && parts[2] === "revisions") return { kind: "revisions", id };
  if (parts.length === 3 && parts[2] === "sections") return { kind: "sections", id };
  if (parts.length === 3 && parts[2] === "lines") return { kind: "lines", id };
  if (parts.length === 3 && parts[2] === "totals") return { kind: "totals", id };
  if (parts.length === 4 && parts[2] === "revisions") {
    const rev = wholeInt(parts[3]);
    return rev == null ? null : { kind: "revision", id, rev };
  }
  if (parts.length === 4 && parts[2] === "sections") {
    const sectionId = positiveInt(parts[3]);
    return sectionId == null ? null : { kind: "section", id, sectionId };
  }
  if (parts.length === 4 && parts[2] === "lines") {
    const lineId = positiveInt(parts[3]);
    return lineId == null ? null : { kind: "line", id, lineId };
  }
  return null;
}

function pathTemplate(match: Match | null): string {
  if (!match) return "/api/v1/estimating/*";
  switch (match.kind) {
    case "estimates":
      return "/api/v1/estimating/estimates";
    case "estimate":
      return "/api/v1/estimating/estimates/{id}";
    case "revisions":
      return "/api/v1/estimating/estimates/{id}/revisions";
    case "revision":
      return "/api/v1/estimating/estimates/{id}/revisions/{rev}";
    case "sections":
      return "/api/v1/estimating/estimates/{id}/sections";
    case "section":
      return "/api/v1/estimating/estimates/{id}/sections/{sectionId}";
    case "lines":
      return "/api/v1/estimating/estimates/{id}/lines";
    case "line":
      return "/api/v1/estimating/estimates/{id}/lines/{lineId}";
    case "totals":
      return "/api/v1/estimating/estimates/{id}/totals";
  }
}

const CHILD_SCOPE = `
  and (
    c.user_id is null
    or btrim(c.user_id) = ''
    or c.user_id = p.user_id
    or c.user_id = p.shop_id
  )
`;

function pageLimit(raw: string | null): number {
  if (raw == null || raw === "") return 50;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return 50;
  return Math.min(100, n);
}

function encodeCursor(id: number): string {
  return Buffer.from(String(id), "utf8").toString("base64url");
}

function decodeCursor(raw: string | null): number | "bad" | null {
  if (raw == null || raw === "") return null;
  try {
    const text = Buffer.from(raw, "base64url").toString("utf8");
    if (!/^[1-9]\d*$/.test(text)) return "bad";
    const n = Number(text);
    return Number.isSafeInteger(n) ? n : "bad";
  } catch {
    return "bad";
  }
}

type ProjectRow = {
  id: number;
  user_id: string;
  shop_id: string;
  number: string;
  name: string;
  client: string;
  description: string;
  status: string;
  bid_state: string | null;
  overhead_pct: number;
  profit_pct: number;
  tax_pct: number;
  tax_exempt: boolean;
  business_pct: number | null;
  business_tabs: string | null;
  overhead_mode: string | null;
  overhead_amount: number | null;
  profit_mode: string | null;
  profit_amount: number | null;
  business_mode: string | null;
  business_amount: number | null;
  business_from_sections: boolean | null;
  tax_scope: string | null;
  tax_material: boolean | null;
  tax_labor: boolean | null;
  labor_basis: string | null;
  labor_profit_pct: number | null;
  material_profit_pct: number | null;
  misc_pct: number | null;
  inhouse_method: string | null;
  inhouse_pct: number | null;
  field_method: string | null;
  field_pct: number | null;
  created_at: string;
};

const PROJECT_COLUMNS = `
  p.id, p.user_id, p.shop_id, p.number, p.name, p.client, p.description, p.status, p.bid_state,
  p.overhead_pct, p.profit_pct, p.tax_pct, p.tax_exempt,
  p.business_pct, p.business_tabs,
  p.overhead_mode, p.overhead_amount, p.profit_mode, p.profit_amount,
  p.business_mode, p.business_amount, p.business_from_sections,
  p.tax_scope, p.tax_material, p.tax_labor,
  p.labor_basis, p.labor_profit_pct, p.material_profit_pct, p.misc_pct,
  p.inhouse_method, p.inhouse_pct, p.field_method, p.field_pct, p.created_at
`;

function bidState(raw: string | null | undefined): "draft" | "published" | "accepted" {
  if (raw === "published" || raw === "accepted") return raw;
  return "draft";
}

function estimateCard(row: ProjectRow) {
  return {
    id: Number(row.id),
    number: row.number,
    name: row.name,
    client: row.client ?? "",
    description: row.description ?? "",
    status: row.status || "estimate",
    bid_state: bidState(row.bid_state),
    created_at: row.created_at,
  };
}

async function loadProject(q: Q, shopId: string, id: number): Promise<ProjectRow | null> {
  const rows = await q<ProjectRow>(
    `select ${PROJECT_COLUMNS} from projects p where p.shop_id = $1 and p.id = $2`,
    [shopId, id],
  );
  return rows[0] ?? null;
}

type LineRow = {
  id: number;
  section: string;
  part_number: string;
  description: string;
  qty: number;
  unit: string;
  unit_cost: number;
  sort_order: number;
  misc_applies: boolean | null;
  misc_base: number | null;
  misc_resolved: boolean | null;
  eng_hours: number | null;
  eng_ot_hours: number | null;
  shop_hours: number | null;
  su_db_hours: number | null;
  su_db_ot_hours: number | null;
  sb_hours: number | null;
  sb_ot_hours: number | null;
  shop_wire_hours: number | null;
  estimate_section_id: number | null;
};

function mapLine(row: LineRow, projectId: number): LineItem {
  return {
    id: Number(row.id),
    projectId,
    section: row.section || "",
    partNumber: row.part_number || "",
    description: row.description || "",
    qty: num(row.qty),
    unit: row.unit || "ea",
    unitCost: num(row.unit_cost),
    sortOrder: num(row.sort_order),
    engHours: num(row.eng_hours),
    engOtHours: num(row.eng_ot_hours),
    shopHours: num(row.shop_hours),
    suDbHours: num(row.su_db_hours),
    suDbOtHours: num(row.su_db_ot_hours),
    sbHours: num(row.sb_hours),
    sbOtHours: num(row.sb_ot_hours),
    shopWireHours: num(row.shop_wire_hours),
    miscApplies: bool(row.misc_applies),
    miscBase: row.misc_base == null ? null : num(row.misc_base),
    miscResolved: bool(row.misc_resolved),
    estimateSectionId: row.estimate_section_id == null ? null : Number(row.estimate_section_id),
  };
}

async function loadLines(q: Q, shopId: string, projectId: number): Promise<LineItem[]> {
  const rows = await q<LineRow>(
    `select c.id, c.section, c.part_number, c.description, c.qty, c.unit, c.unit_cost, c.sort_order,
            c.misc_applies, c.misc_base, c.misc_resolved,
            c.eng_hours, c.eng_ot_hours, c.shop_hours, c.su_db_hours, c.su_db_ot_hours,
            c.sb_hours, c.sb_ot_hours, c.shop_wire_hours, c.estimate_section_id
       from line_items c
       join projects p on p.id = c.project_id
      where p.shop_id = $1 and p.id = $2
      ${CHILD_SCOPE}
      order by c.sort_order, c.id`,
    [shopId, projectId],
  );
  return rows.map((row) => mapLine(row, projectId));
}

async function loadChanges(q: Q, shopId: string, projectId: number): Promise<ChangeOrder[]> {
  const rows = await q<{
    id: number;
    number: string;
    title: string;
    amount: number;
    status: string;
    notes: string;
    created_at: string;
  }>(
    `select c.id, c.number, c.title, c.amount, c.status, c.notes, c.created_at
       from change_orders c
       join projects p on p.id = c.project_id
      where p.shop_id = $1 and p.id = $2
      ${CHILD_SCOPE}
      order by c.id`,
    [shopId, projectId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    projectId,
    number: row.number || "",
    title: row.title || "",
    amount: num(row.amount),
    status: (row.status === "approved" || row.status === "void" ? row.status : "open") as ChangeStatus,
    notes: row.notes || "",
    createdAt: String(row.created_at ?? ""),
    isTest: false,
  }));
}

async function loadSections(q: Q, shopId: string, projectId: number) {
  const rows = await q<{
    id: number;
    name: string;
    sort_order: number;
    description: string | null;
    business_pct: number | null;
    business_material: boolean | null;
    business_labor: boolean | null;
    business_rest: boolean | null;
    is_default: boolean | null;
    locked: boolean | null;
  }>(
    `select c.id, c.name, c.sort_order, c.description, c.business_pct,
            c.business_material, c.business_labor, c.business_rest, c.is_default, c.locked
       from estimate_sections c
       join projects p on p.id = c.project_id
      where p.shop_id = $1 and p.id = $2
      ${CHILD_SCOPE}
      order by c.sort_order, c.id`,
    [shopId, projectId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    projectId,
    name: row.name,
    sortOrder: num(row.sort_order),
    description: row.description ?? "",
    businessPct: num(row.business_pct),
    businessMaterial: bool(row.business_material),
    businessLabor: bool(row.business_labor),
    businessRest: bool(row.business_rest),
    isDefault: bool(row.is_default),
    locked: bool(row.locked),
  }));
}

/** Server totals for one estimate. Same computeTotals path as the screen. */
export async function estimateTotals(q: Q, shopId: string, projectId: number) {
  const project = await loadProject(q, shopId, projectId);
  if (!project) return null;
  const [items, changes, sections] = await Promise.all([
    loadLines(q, shopId, projectId),
    loadChanges(q, shopId, projectId),
    loadSections(q, shopId, projectId),
  ]);
  const pricing = await readShopHourPricing(q, shopId, {
    projectId,
    bidState: project.bid_state,
  });
  let costBlocks = undefined;
  if (await cachedTableExists(q, "estimate_cost_blocks")) {
    const state = await loadEstimateCostState(q, {
      projectId,
      shopId,
      status: project.status,
      bidState: project.bid_state,
      hourRates: pricing.rates,
      management: pricing.management,
    });
    costBlocks = state.blocks;
  }
  const totals = computeTotals(
    {
      overheadPct: num(project.overhead_pct),
      profitPct: num(project.profit_pct),
      taxPct: num(project.tax_pct),
      taxExempt: Boolean(project.tax_exempt),
      businessPct: num(project.business_pct),
      businessTabs: parseBusinessTabs(project.business_tabs),
      overheadMode: project.overhead_mode === "fixed" ? "fixed" : "rate",
      overheadAmount: num(project.overhead_amount),
      profitMode: project.profit_mode === "fixed" ? "fixed" : "rate",
      profitAmount: num(project.profit_amount),
      businessMode: project.business_mode === "fixed" ? "fixed" : "rate",
      businessAmount: num(project.business_amount),
      businessFromSections: bool(project.business_from_sections),
      taxScope: project.tax_scope === "lines" ? "lines" : "subtotal",
      taxMaterial: project.tax_material !== false,
      taxLabor: bool(project.tax_labor),
      laborBasis: project.labor_basis === "hours" ? "hours" : "percent",
      laborProfitPct: project.labor_profit_pct == null ? null : num(project.labor_profit_pct),
      materialProfitPct: project.material_profit_pct == null ? null : num(project.material_profit_pct),
      miscPct: num(project.misc_pct),
      inhouseMethod: managementMethodOf(project.inhouse_method),
      inhousePct: num(project.inhouse_pct),
      fieldMethod: managementMethodOf(project.field_method),
      fieldPct: num(project.field_pct),
      sections,
      hourRates: pricing.rates,
      hourAdjustments: pricing.adjustments,
      managementRates: pricing.management,
      costBlocks,
    },
    items,
    changes,
  );
  return { ...totals, computed: "server" as const };
}

async function listPaged<T extends { id: number }>(
  rows: T[],
  limit: number,
): Promise<{ data: T[]; next: string | null }> {
  const more = rows.length > limit;
  const data = more ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  return { data, next: more && last ? encodeCursor(last.id) : null };
}

export async function dispatchEstimating(
  q: Q,
  credential: ApiCredential,
  request: Request,
  splat: string,
): Promise<Response> {
  const match = matchEstimatingPath(splat);
  const template = pathTemplate(match);
  const finish = async (status: number, body: unknown) => {
    await recordApiAudit(q, {
      shopId: credential.shopId,
      credentialId: credential.id,
      method: request.method,
      pathTemplate: template,
      status,
    });
    return apiJson(status, body);
  };
  const enabled = await moduleEnabled(q, credential.shopId, "estimate");
  if (!enabled || !match) return finish(404, { error: "not_found" });
  if (!credential.modules.includes("estimate")) return finish(403, { error: "forbidden" });
  if (request.method !== "GET") return finish(403, { error: "forbidden" });

  const url = new URL(request.url);
  // Estimates stay on the home company. Parts shares do not widen this read.
  const scope = await resolveModuleScope(q, { shopId: credential.shopId, moduleId: "estimate" });
  const shopId = visibleShopIds(scope, "estimates")[0] || credential.shopId;
  if (match.kind === "estimates") {
    const cursor = decodeCursor(url.searchParams.get("cursor"));
    if (cursor === "bad") return finish(400, { error: "invalid_cursor" });
    const limit = pageLimit(url.searchParams.get("limit"));
    const status = url.searchParams.get("status");
    const bid = url.searchParams.get("bid_state");
    const since = url.searchParams.get("changed_since");
    if (since && Number.isNaN(Date.parse(since))) return finish(400, { error: "invalid_filter" });
    const rows = await q<ProjectRow & { id: number }>(
      `select ${PROJECT_COLUMNS}
         from projects p
        where p.shop_id = $1
          and ($2::int is null or p.id > $2)
          and ($3::text is null or p.status = $3)
          and ($4::text is null or p.bid_state = $4)
          and ($5::timestamptz is null or p.created_at >= $5)
        order by p.id
        limit $6`,
      [shopId, cursor, status, bid, since, limit + 1],
    );
    const page = await listPaged(rows.map((row) => ({ ...estimateCard(row), id: Number(row.id) })), limit);
    return finish(200, page);
  }

  const project = await loadProject(q, shopId, match.id);
  if (!project) return finish(404, { error: "not_found" });

  if (match.kind === "estimate") {
    const card = estimateCard(project);
    return finish(200, {
      ...card,
      tax_pct: num(project.tax_pct),
      tax_exempt: bool(project.tax_exempt),
      tax_scope: project.tax_scope === "lines" ? "lines" : "subtotal",
      tax_material: project.tax_material !== false,
      tax_labor: bool(project.tax_labor),
    });
  }
  if (match.kind === "revisions" || match.kind === "revision") {
    const rows = await q<{ id: number; rev: number; status: string; notes: string | null; baseline: number | null; published_at: string | null }>(
      `select c.id, c.rev, c.status, c.notes, c.baseline, c.published_at
         from estimate_revisions c
         join projects p on p.id = c.project_id
        where p.shop_id = $1 and p.id = $2
          and ($3::int is null or c.rev = $3)
        ${CHILD_SCOPE}
        order by c.rev, c.id`,
      [shopId, match.id, match.kind === "revision" ? match.rev : null],
    );
    const data = rows.map((row) => ({
      id: Number(row.id),
      rev: Number(row.rev),
      status: row.status || "",
      notes: row.notes ?? "",
      baseline: row.baseline == null ? null : num(row.baseline),
      published_at: row.published_at,
    }));
    if (match.kind === "revision") {
      const one = data[0];
      if (!one) return finish(404, { error: "not_found" });
      return finish(200, one);
    }
    return finish(200, { data, next: null });
  }
  if (match.kind === "sections" || match.kind === "section") {
    const sections = await loadSections(q, shopId, match.id);
    if (match.kind === "section") {
      const one = sections.find((row) => row.id === match.sectionId);
      if (!one) return finish(404, { error: "not_found" });
      return finish(200, one);
    }
    return finish(200, { data: sections, next: null });
  }
  if (match.kind === "lines" || match.kind === "line") {
    const lines = await loadLines(q, shopId, match.id);
    const data = lines.map((line) => ({
      id: line.id,
      section: line.section,
      part_number: line.partNumber,
      description: line.description,
      qty: line.qty,
      unit: line.unit,
      unit_cost: line.unitCost,
      sort_order: line.sortOrder,
      status: "stored",
    }));
    if (match.kind === "line") {
      const one = data.find((row) => row.id === match.lineId);
      if (!one) return finish(404, { error: "not_found" });
      return finish(200, one);
    }
    return finish(200, { data, next: null });
  }
  const totals = await estimateTotals(q, shopId, match.id);
  if (!totals) return finish(404, { error: "not_found" });
  return finish(200, totals);
}

export async function authorizeModuleApi(
  q: Q,
  request: Request,
): Promise<{ ok: true; credential: ApiCredential } | { ok: false; response: Response }> {
  const credential = await credentialFromBearer(q, bearerFromRequest(request));
  if (!credential) return { ok: false, response: apiJson(401, { error: "unauthorized" }) };
  return { ok: true, credential };
}
