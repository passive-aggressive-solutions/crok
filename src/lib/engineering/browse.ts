/**
 * Paged drawing list. The SQL limit is a bound parameter.
 * Sort text from the request never lands in the statement.
 */
import type { Sql } from "../db.ts";
import { assertEngineeringOpen, ENGINEERING_NOT_FOUND, type EngineeringNotFound } from "./gate.ts";
import { isLoadtestDrawing } from "./load-tag.ts";
import { canChangeDrawings, canEditVaultSettings, canViewDrawings } from "./roles.ts";
import { checkedOutByLabel, loadShopPersonNames } from "./shop-person.ts";
import type { VaultActor } from "./store.ts";
import { vaultKind, type VaultKind } from "./dwg-header.ts";

export const BROWSE_PAGE_SIZE = 12;
export const BROWSE_PAGE_MAX = 40;

const SORTS = {
  name: "d.drawing_number asc nulls last, d.id asc",
  size: "r.size_bytes desc nulls last, d.id asc",
  status: "d.status asc, d.id asc",
  job: "j.number asc, d.drawing_number asc nulls last, d.id asc",
  checkout: "d.checked_out_by asc nulls last, d.id asc",
} as const;

export type BrowseSort = keyof typeof SORTS;
export type BrowseCheckout = "any" | "out" | "free";
export type BrowseLoadtest = "all" | "hide" | "only";
export type BrowseType = "" | VaultKind;

export type BrowseInput = {
  fieldJobId?: number | null;
  q?: string | null;
  type?: string | null;
  sizeMin?: number | null;
  sizeMax?: number | null;
  checkout?: string | null;
  who?: string | null;
  sort?: string | null;
  loadtest?: string | null;
  page?: number | null;
  pageSize?: number | null;
};

export type BrowseRow = {
  id: string;
  revisionId: string | null;
  fieldJobId: number | null;
  jobNumber: string;
  jobName: string;
  drawingNumber: string;
  title: string;
  filename: string;
  kind: VaultKind;
  size: number;
  status: string;
  checkedOutBy: string | null;
  checkedOutByName: string | null;
  checkoutExpiresAt: string | null;
  loadtest: boolean;
  hasPlot: boolean;
};

export type BrowsePage = {
  jobs: { id: number; number: string; name: string; count: number }[];
  rows: BrowseRow[];
  total: number;
  page: number;
  pageSize: number;
  canChange: boolean;
  canSettings: boolean;
};

export type BrowseQuery = { text: string; params: unknown[]; page: number; pageSize: number; sort: BrowseSort };

function like(q: string): string {
  const cleaned = q.trim().slice(0, 80).replace(/[%_\\]/g, "");
  return cleaned ? `%${cleaned}%` : "";
}

function whole(value: number | null | undefined, fallback: number, max: number): number {
  if (value == null || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

export function browseQuery(shopId: string, input: BrowseInput): BrowseQuery {
  const pageSize = whole(input.pageSize, BROWSE_PAGE_SIZE, BROWSE_PAGE_MAX);
  const page = whole(input.page, 1, 100000);
  const sortKey = input.sort && input.sort in SORTS ? (input.sort as BrowseSort) : "name";
  const type = (input.type ?? "").trim().toLowerCase();
  const checkout = input.checkout === "out" || input.checkout === "free" ? input.checkout : "any";
  const loadtest = input.loadtest === "hide" || input.loadtest === "only" ? input.loadtest : "all";
  const who = (input.who ?? "").trim().slice(0, 80);
  const params: unknown[] = [
    shopId,
    input.fieldJobId ?? null,
    like(input.q ?? ""),
    type,
    input.sizeMin ?? null,
    input.sizeMax ?? null,
    checkout,
    who,
    loadtest,
    pageSize,
    (page - 1) * pageSize,
  ];
  const text = `
    select d.id, d.field_job_id, coalesce(j.number, '') as job_number, coalesce(j.name, '') as job_name,
           d.drawing_number, d.title, d.status, d.checked_out_by, d.checkout_expires_at,
           d.discipline, r.id as revision_id, r.original_filename, r.size_bytes,
           (r.plot_volume_key is not null) as has_plot,
           count(*) over() as total
      from drawings d
      left join field_jobs j on j.id = d.field_job_id and j.shop_id = d.shop_id
      left join lateral (
        select id, original_filename, size_bytes, plot_volume_key
          from drawing_revisions
         where drawing_id = d.id and shop_id = d.shop_id and deleted_at is null
         order by created_at desc, id desc
         limit 1
      ) r on true
     where d.shop_id = $1
       and d.deleted_at is null
       and ($2::int is null or d.field_job_id = $2)
       and (
         $3::text = ''
         or d.drawing_number ilike $3
         or d.title ilike $3
         or j.number ilike $3
         or r.original_filename ilike $3
       )
       and (
         $4::text = ''
         or ($4 = 'dwg' and r.original_filename ilike '%.dwg')
         or ($4 = 'dxf' and r.original_filename ilike '%.dxf')
         or ($4 = 'pdf' and (r.original_filename ilike '%.pdf' or r.plot_volume_key is not null))
         or ($4 = 'image' and r.original_filename ~* '\\.(png|jpe?g|webp)$')
         or ($4 = 'other' and r.original_filename !~* '\\.(dwg|dxf|pdf|png|jpe?g|webp)$')
       )
       and ($5::bigint is null or r.size_bytes >= $5)
       and ($6::bigint is null or r.size_bytes <= $6)
       and (
         $7::text = 'any'
         or ($7 = 'out' and d.checked_out_by is not null and (d.checkout_expires_at is null or d.checkout_expires_at >= now()))
         or ($7 = 'free' and (d.checked_out_by is null or (d.checkout_expires_at is not null and d.checkout_expires_at < now())))
       )
       and ($8::text = '' or d.checked_out_by = $8)
       and (
         $9::text = 'all'
         or ($9 = 'hide' and d.drawing_number not like 'LOADTEST-%')
         or ($9 = 'only' and d.drawing_number like 'LOADTEST-%' and d.discipline = 'loadtest')
       )
     order by ${SORTS[sortKey]}
     limit $10 offset $11`;
  return { text, params, page, pageSize, sort: sortKey };
}

function num(value: number | string | null | undefined): number {
  if (value == null) return 0;
  return typeof value === "number" ? value : Number(value);
}

function iso(value: string | Date | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

export async function browseDrawings(
  sql: Sql,
  actor: VaultActor,
  input: BrowseInput,
): Promise<EngineeringNotFound | BrowsePage> {
  const gate = await assertEngineeringOpen(sql);
  if (!("open" in gate)) return gate;
  if (!canViewDrawings(actor)) return ENGINEERING_NOT_FOUND;
  const query = browseQuery(actor.shopId, input);
  const jobs = await sql.query<{ id: number; number: string; name: string; count: number | string }>(
    `select j.id, j.number, j.name, count(d.id)::int as count
       from field_jobs j
       join drawings d on d.field_job_id = j.id and d.shop_id = j.shop_id and d.deleted_at is null
      where j.shop_id = $1
      group by j.id, j.number, j.name
      order by j.number
      limit 40`,
    [actor.shopId],
  );
  const rows = await sql.query<{
    id: string | number;
    field_job_id: number | null;
    job_number: string;
    job_name: string;
    drawing_number: string;
    title: string;
    status: string;
    checked_out_by: string | null;
    checkout_expires_at: string | Date | null;
    discipline: string | null;
    revision_id: string | number | null;
    original_filename: string | null;
    size_bytes: number | string | null;
    has_plot: boolean;
    total: number | string;
  }>(query.text, query.params);
  const total = rows[0] ? num(rows[0].total) : 0;
  const personNames = await loadShopPersonNames(
    sql,
    actor.shopId,
    rows.map((row) => row.checked_out_by),
  );
  return {
    jobs: jobs.map((row) => ({ id: Number(row.id), number: row.number, name: row.name, count: num(row.count) })),
    rows: rows.map((row) => ({
      id: String(row.id),
      revisionId: row.revision_id == null ? null : String(row.revision_id),
      fieldJobId: row.field_job_id == null ? null : Number(row.field_job_id),
      jobNumber: row.job_number ?? "",
      jobName: row.job_name ?? "",
      drawingNumber: row.drawing_number ?? "",
      title: row.title ?? "",
      filename: row.original_filename ?? "",
      kind: vaultKind(row.original_filename ?? ""),
      size: num(row.size_bytes),
      status: row.status,
      checkedOutBy: row.checked_out_by,
      checkedOutByName: checkedOutByLabel(row.checked_out_by, personNames),
      checkoutExpiresAt: iso(row.checkout_expires_at),
      loadtest: isLoadtestDrawing({ drawingNumber: row.drawing_number, discipline: row.discipline }),
      hasPlot: Boolean(row.has_plot),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    canChange: canChangeDrawings(actor),
    canSettings: canEditVaultSettings(actor),
  };
}
